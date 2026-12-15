import test from "node:test";
import assert from "node:assert/strict";
import { createAuthServices } from "../../server/src/middleware/auth.js";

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
