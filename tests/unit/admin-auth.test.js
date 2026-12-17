import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createAuthServices } from "../../server/src/middleware/auth.js";
import { isValidAdminEmail } from "../../server/src/routes/admin.js";

const adminCredential={id:"primary-admin",email:"owner@example.com",authVersion:0};
const database={collection(name){return{async findOne(){return name==="admin_credentials"?adminCredential:null}}}};
const services=createAuthServices("seller-jwt-secret-for-tests","admin-jwt-secret-for-tests",async()=>database);
function invoke(middleware,token){
  return new Promise(resolve=>{
    const req={headers:token?{authorization:"Bearer "+token}:{}};
    const result={statusCode:200,body:null,next:false};
    const res={
      status(code){result.statusCode=code;return this},
      json(body){result.body=body;resolve(result);return this}
    };
    middleware(req,res,()=>{result.next=true;result.payload=req.admin||req.user;resolve(result)});
  });
}

test("dedicated admin token is accepted by admin middleware",async()=>{
  const token=services.adminTokenFor({id:"primary-admin",email:"owner@example.com",name:"Admin"});
  const result=await invoke(services.adminAuth,token);
  assert.equal(result.next,true);
  assert.equal(result.payload.role,"owner");
  assert.deepEqual(result.payload.permissions,["*"]);
});

test("admin token cannot authenticate as a seller",async()=>{
  const token=services.adminTokenFor({id:"primary-admin",email:"owner@example.com",name:"Admin"});
  const result=await invoke(services.auth,token);
  assert.equal(result.next,false);
  assert.equal(result.statusCode,401);
});

test("seller token cannot authenticate as an administrator",async()=>{
  const token=services.tokenFor({id:"seller-1",email:"seller@example.com",name:"Seller"});
  const result=await invoke(services.adminAuth,token);
  assert.equal(result.next,false);
  assert.equal(result.statusCode,401);
});

test("customer token cannot authenticate as an administrator",async()=>{
  const token=services.customerTokenFor({id:"buyer-1",email:"buyer@example.com",name:"Buyer"});
  const result=await invoke(services.adminAuth,token);
  assert.equal(result.next,false);
  assert.equal(result.statusCode,401);
});


test("staff administrator identity is revalidated from its database record",async()=>{
  const staff={id:"staff-42",email:"support@example.com",name:"Support",role:"support_agent",status:"active",isActive:true,authVersion:2};
  const database={collection(name){return{async findOne(query){return name==="admin_credentials"&&query.id===staff.id&&query.email===staff.email?staff:null}}}};
  const auth=createAuthServices("seller-jwt-secret-for-tests","admin-jwt-secret-for-tests",async()=>database);
  const token=auth.adminTokenFor({id:staff.id,email:staff.email,name:staff.name,authVersion:staff.authVersion});
  const result=await invoke(auth.adminAuth,token);
  assert.equal(result.next,true);
  assert.equal(result.payload.role,"support_agent");
  assert.deepEqual(result.payload.permissions,["support:cases:read","support:cases:reply","buyers:read_limited","orders:read_limited"]);
});

test("suspended staff administrator sessions are rejected",async()=>{
  const staff={id:"staff-43",email:"suspended@example.com",role:"support_agent",status:"suspended",isActive:false,authVersion:0};
  const database={collection(name){return{async findOne(query){return name==="admin_credentials"&&query.id===staff.id?staff:null}}}};
  const auth=createAuthServices("seller-jwt-secret-for-tests","admin-jwt-secret-for-tests",async()=>database);
  const token=auth.adminTokenFor({id:staff.id,email:staff.email,name:"Suspended"});
  const result=await invoke(auth.adminAuth,token);
  assert.equal(result.next,false);
  assert.equal(result.statusCode,401);
});


test("password-only administrator bootstrap receives an enrollment-only passkey session", async()=>{
  const originalSecret=process.env.ADMIN_JWT_SECRET;
  process.env.ADMIN_JWT_SECRET="unit-test-admin-jwt-secret";
  const routes=new Map();
  const app={post(path,...handlers){routes.set("POST "+path,handlers)},get(path,...handlers){routes.set("GET "+path,handlers)},patch(path,...handlers){routes.set("PATCH "+path,handlers)},delete(path,...handlers){routes.set("DELETE "+path,handlers)}};
  const credential={id:"primary-admin",email:"owner@example.com",passwordHash:"bcrypt-hash",authVersion:0};
  const database={collection(name){return{
    async findOne(){return name==="admin_credentials"?credential:null},
    find(){return{async toArray(){return[]}}},
    async insertOne(){return{insertedId:"new"}},
    async deleteMany(){return{deletedCount:0}}
  }}};
  const {registerAdminRoutes}=await import("../../server/src/routes/admin.js");
  registerAdminRoutes(app,{db:async()=>database,adminAuth:(_req,_res,next)=>next(),adminTokenFor:admin=>admin.mfaSetupOnly?"restricted-token":"full-token",adminEmail:"owner@example.com",bcrypt:{async compare(password){return password==="correct-password"},async hash(){return"hashed"}},randomBytes:size=>Buffer.alloc(size,7),randomUUID:()=>"challenge-1",sendAdminPasswordResetEmail:async()=>({messageId:"reset"}),sendAdminInvitationEmail:async()=>({messageId:"invite"}),frontendUrl:"https://quick-cart-ad3n1x.vercel.app"});
  const handler=routes.get("POST /api/admin/auth/login").at(-1);
  const result={status:200,body:null,headers:{}};
  const req={body:{email:"owner@example.com",password:"correct-password"}};
  const res={setHeader(name,value){result.headers[name]=value},status(code){result.status=code;return this},json(body){result.body=body;return this}};
  try{
    await handler(req,res);
    assert.equal(result.status,200);
    assert.equal(result.body.passkeySetupRequired,true);
    assert.equal(result.body.token,"restricted-token");
    assert.equal(result.headers["Cache-Control"],"no-store");
  }finally{
    if(originalSecret===undefined)delete process.env.ADMIN_JWT_SECRET;
    else process.env.ADMIN_JWT_SECRET=originalSecret;
  }
});


test("passkey recovery requires the password and consumes a single-use recovery code", async()=>{
  const code="A1B2C3D4E5F60718293A4B5C6D7E8F90";
  const codeHash=createHash("sha256").update(code).digest("hex");
  const credential={id:"primary-admin",email:"owner@example.com",name:"Owner",passwordHash:"bcrypt-hash",authVersion:4,passkeyRecoveryCodeHashes:[codeHash]};
  let revokedPasskeys=0,clearedChallenges=0,auditEvents=0;
  const database={collection(name){
    if(name==="admin_credentials")return{
      async findOne(){return credential},
      async updateOne(filter,update){
        if(filter.authVersion!==credential.authVersion||!credential.passkeyRecoveryCodeHashes.includes(filter.passkeyRecoveryCodeHashes))return{matchedCount:0};
        credential.passkeyRecoveryCodeHashes=credential.passkeyRecoveryCodeHashes.filter(value=>value!==update.$pull.passkeyRecoveryCodeHashes);
        credential.authVersion+=Number(update.$inc.authVersion||0);
        Object.assign(credential,update.$set||{});
        return{matchedCount:1};
      }
    };
    if(name==="admin_passkeys")return{async deleteMany(){revokedPasskeys++;return{deletedCount:1}}};
    if(name==="admin_webauthn_challenges")return{async deleteMany(){clearedChallenges++;return{deletedCount:1}}};
    if(name==="admin_audit_events")return{async insertOne(){auditEvents++;return{insertedId:"audit"}}};
    return{};
  }};
  const routes=new Map();
  const app={post(path,...handlers){routes.set("POST "+path,handlers)},get(path,...handlers){routes.set("GET "+path,handlers)},patch(path,...handlers){routes.set("PATCH "+path,handlers)},delete(path,...handlers){routes.set("DELETE "+path,handlers)}};
  const {registerAdminRoutes}=await import("../../server/src/routes/admin.js");
  registerAdminRoutes(app,{db:async()=>database,adminAuth:(_req,_res,next)=>next(),adminEnrollmentAuth:(_req,_res,next)=>next(),adminTokenFor:admin=>admin.mfaSetupOnly?"setup-only-token":"full-token",adminEmail:"owner@example.com",bcrypt:{async compare(password){return password==="correct-password"},async hash(){return"hashed"}},randomBytes:size=>Buffer.alloc(size,7),randomUUID:()=>"challenge-1",sendAdminPasswordResetEmail:async()=>({messageId:"reset"}),sendAdminInvitationEmail:async()=>({messageId:"invite"}),frontendUrl:"https://quick-cart-ad3n1x.vercel.app"});
  const handler=routes.get("POST /api/admin/auth/passkeys/recover").at(-1);
  const invoke=async(recoveryCode,password="correct-password")=>{
    const result={status:200,body:null,headers:{}};
    const req={body:{email:"owner@example.com",password,recoveryCode}};
    const res={setHeader(name,value){result.headers[name]=value},status(code){result.status=code;return this},json(body){result.body=body;return this}};
    await handler(req,res);
    return result;
  };
  const invalidPassword=await invoke(code,"wrong-password");
  assert.equal(invalidPassword.status,401);
  assert.deepEqual(credential.passkeyRecoveryCodeHashes,[codeHash]);
  const formattedCode=code.match(/.{1,4}/g).join("-");
  const first=await invoke(formattedCode);
  assert.equal(first.status,200);
  assert.equal(first.body.passkeySetupRequired,true);
  assert.equal(first.body.token,"setup-only-token");
  assert.equal(credential.authVersion,5);
  assert.equal(credential.passkeyEnrollmentRequired,true);
  assert.deepEqual(credential.passkeyRecoveryCodeHashes,[]);
  assert.equal(revokedPasskeys,1);
  assert.equal(clearedChallenges,1);
  assert.equal(auditEvents,1);
  assert.equal(first.headers["Cache-Control"],"no-store");
  const replay=await invoke(code);
  assert.equal(replay.status,401);
  assert.equal(revokedPasskeys,1);
});

test("recovery-required administrator login forces fresh passkey enrollment even if old passkeys remain",async()=>{
  const originalSecret=process.env.ADMIN_JWT_SECRET;
  process.env.ADMIN_JWT_SECRET="unit-test-admin-jwt-secret";
  const routes=new Map();
  const credential={id:"primary-admin",email:"owner@example.com",passwordHash:"bcrypt-hash",authVersion:5,passkeyEnrollmentRequired:true};
  const database={collection(name){return{
    async findOne(){return name==="admin_credentials"?credential:null},
    find(){return{async toArray(){return name==="admin_passkeys"?[{id:"old-passkey",credentialId:"stale-credential"}]:[]}}},
    async insertOne(){return{insertedId:"new"}},
    async deleteMany(){return{deletedCount:0}}
  }}};
  const app={post(path,...handlers){routes.set("POST "+path,handlers)},get(path,...handlers){routes.set("GET "+path,handlers)},patch(path,...handlers){routes.set("PATCH "+path,handlers)},delete(path,...handlers){routes.set("DELETE "+path,handlers)}};
  const {registerAdminRoutes}=await import("../../server/src/routes/admin.js");
  registerAdminRoutes(app,{db:async()=>database,adminAuth:(_req,_res,next)=>next(),adminTokenFor:admin=>admin.mfaSetupOnly?"restricted-enrollment-token":"full-token",adminEmail:"owner@example.com",bcrypt:{async compare(password){return password==="correct-password"},async hash(){return"hashed"}},randomBytes:size=>Buffer.alloc(size,7),randomUUID:()=>"challenge-1",sendAdminPasswordResetEmail:async()=>({messageId:"reset"}),sendAdminInvitationEmail:async()=>({messageId:"invite"}),frontendUrl:"https://quick-cart-ad3n1x.vercel.app"});
  const handler=routes.get("POST /api/admin/auth/login").at(-1);
  const result={status:200,body:null,headers:{}};
  const req={body:{email:"owner@example.com",password:"correct-password"}};
  const res={setHeader(name,value){result.headers[name]=value},status(code){result.status=code;return this},json(body){result.body=body;return this}};
  try{
    await handler(req,res);
    assert.equal(result.status,200);
    assert.equal(result.body.passkeySetupRequired,true);
    assert.equal(result.body.passkeyRequired,undefined);
    assert.equal(result.body.token,"restricted-enrollment-token");
    assert.equal(result.headers["Cache-Control"],"no-store");
  }finally{
    if(originalSecret===undefined)delete process.env.ADMIN_JWT_SECRET;
    else process.env.ADMIN_JWT_SECRET=originalSecret;
  }
});

test("administrator invitation email validation rejects malformed and oversized input without regex backtracking",()=>{
  assert.equal(isValidAdminEmail("owner@example.com"),true);
  assert.equal(isValidAdminEmail("First.Last+tag@sub.example.co"),true);
  assert.equal(isValidAdminEmail("not-an-email"),false);
  assert.equal(isValidAdminEmail("owner@@example.com"),false);
  assert.equal(isValidAdminEmail(".owner@example.com"),false);
  assert.equal(isValidAdminEmail("owner@-example.com"),false);
  assert.equal(isValidAdminEmail("owner@example"),false);
  assert.equal(isValidAdminEmail("owner@exa_mple.com"),false);
  assert.equal(isValidAdminEmail("a".repeat(100000)+"!@!.".repeat(100000)),false);
});

test("every administrator endpoint applies the shared rate limiter before route handlers",async()=>{
  const routes=new Map();
  const adminRateLimit=(_req,_res,next)=>next();
  const passThrough=(_req,_res,next)=>next();
  const app={
    post(path,...handlers){routes.set("POST "+path,handlers)},
    get(path,...handlers){routes.set("GET "+path,handlers)},
    patch(path,...handlers){routes.set("PATCH "+path,handlers)},
    delete(path,...handlers){routes.set("DELETE "+path,handlers)}
  };
  const {registerAdminRoutes}=await import("../../server/src/routes/admin.js");
  registerAdminRoutes(app,{
    db:async()=>({collection:()=>({})}),
    adminAuth:passThrough,
    adminEnrollmentAuth:passThrough,
    adminRateLimit,
    adminTokenFor:()=> "test-token",
    adminEmail:"owner@example.com",
    bcrypt:{async compare(){return false},async hash(){return "hash"}},
    randomBytes:size=>Buffer.alloc(size,1),
    randomUUID:()=>"test-id",
    frontendUrl:"https://quick-cart-ad3n1x.vercel.app"
  });
  assert.equal(routes.size,14);
  for(const [route,handlers] of routes){
    assert.equal(handlers[0],adminRateLimit,route+" must be rate-limited before authentication or route logic");
  }
});
