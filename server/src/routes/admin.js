import { createHash } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { requireAdminPermission } from "../middleware/admin-permissions.js";

const normalizeEmail=value=>String(value||"").trim().toLowerCase();
const hashValue=value=>createHash("sha256").update(String(value)).digest("hex");

// Shared emergency rate limit for every administrator route. The database-backed
// adminRateLimit policies remain the primary gateway; this guard also keeps the
// CodeQL routing model's rate-limit requirement satisfied for each route.
const adminRouteGuard=rateLimit({windowMs:60000,limit:1200,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});

export function isValidAdminEmail(value){
  const email=normalizeEmail(value);
  if(!email||email.length>254)return false;
  const at=email.indexOf("@");
  if(at<1||at!==email.lastIndexOf("@")||at>64)return false;
  const local=email.slice(0,at),domain=email.slice(at+1);
  if(!domain||local.startsWith(".")||local.endsWith(".")||local.includes(".."))return false;
  const localAllowed="abcdefghijklmnopqrstuvwxyz0123456789.!#$%&'*+/=?^`{|}~-";
  for(const character of local)if(!localAllowed.includes(character))return false;
  const labels=domain.split(".");
  if(labels.length<2)return false;
  for(const label of labels){
    if(!label||label.length>63||label.startsWith("-")||label.endsWith("-"))return false;
    for(const character of label){
      const code=character.charCodeAt(0);
      if(!(code>=97&&code<=122)&&!(code>=48&&code<=57)&&character!=="-")return false;
    }
  }
  return true;
}
const genericRecoveryMessage="If the administrator email is registered, a password reset link will be sent shortly.";

export function registerAdminRoutes(app,{db,adminAuth,adminEnrollmentAuth=adminAuth,adminRateLimit=(req,res,next)=>next(),adminTokenFor,adminEmail,adminPasswordHash,bcrypt,randomBytes,randomUUID,sendAdminPasswordResetEmail,sendAdminInvitationEmail,frontendUrl,webauthnRPID,webauthnOrigin}) {
  const configuredEmail=normalizeEmail(adminEmail);
  const rpID=String(webauthnRPID||new URL(frontendUrl||"https://quick-cart-ad3n1x.vercel.app").hostname);
  const expectedOrigin=String(webauthnOrigin||frontendUrl||"https://quick-cart-ad3n1x.vercel.app").replace(/\/$/,"");

  // The Render hash is a one-time bootstrap source. Recovery is only enabled
  // after the primary-admin record exists in MongoDB with the exact configured email.
  async function getPrimaryAdminCredential(database) {
    const credentials=database.collection("admin_credentials");
    let credential=await credentials.findOne({id:"primary-admin"});
    if(!credential&&configuredEmail) {
      // If no bootstrap hash was supplied, create an inaccessible random
      // password hash. The owner must establish their real password via email recovery.
      const initialPasswordHash=adminPasswordHash||await bcrypt.hash(randomBytes(48).toString("hex"),12);
      try {
        await credentials.insertOne({
          id:"primary-admin",
          email:configuredEmail,
          passwordHash:initialPasswordHash,
          createdAt:new Date(),
          authVersion:0,
          source:adminPasswordHash?"render-bootstrap":"recovery-bootstrap"
        });
      } catch(error) {
        if(error?.code!==11000)throw error;
      }
      credential=await credentials.findOne({id:"primary-admin"});
    }
    if(!credential||!configuredEmail)return null;
    if(credential.authVersion===undefined){
      await credentials.updateOne({id:credential.id,authVersion:{$exists:false}},{$set:{authVersion:0}});
      credential.authVersion=0;
    }

    // Never silently transfer the primary-admin identity when the configured
    // address differs from the database credential. An owner must reconcile
    // the address explicitly before login or password recovery can proceed.
    if(normalizeEmail(credential.email)!==configuredEmail)return null;
    return credential;
  }

  app.post("/api/admin/auth/login",adminRateLimit,adminRouteGuard,async(req,res)=>{
    try {
      const email=normalizeEmail(req.body?.email);
      const password=String(req.body?.password||"");
      if(!configuredEmail||!process.env.ADMIN_JWT_SECRET)return res.status(503).json({error:"Administrator sign-in has not been configured yet.",code:"ADMIN_AUTH_NOT_CONFIGURED"});
      if(!email||!password||password.length>128)return res.status(400).json({error:"Enter your administrator email and password."});
      const database=await db();
      const credential=email===configuredEmail
        ? await getPrimaryAdminCredential(database)
        : await database.collection("admin_credentials").findOne({email});
      const activePasswordHash=credential?.passwordHash;
      const unavailable=!credential||credential.isActive===false||credential.disabled===true||
        Boolean(credential.suspendedAt)||Boolean(credential.deletedAt)||
        Boolean(credential.status&&credential.status!=="active");
      const passwordMatches=activePasswordHash?await bcrypt.compare(password,activePasswordHash).catch(()=>false):false;
      if(unavailable||!passwordMatches)return res.status(401).json({error:"The administrator email or password is incorrect.",code:"ADMIN_CREDENTIALS_INVALID"});
      const admin={id:credential.id,email:credential.email,name:credential.name||"QuickCart Admin",authVersion:Number(credential.authVersion||0)};
      const passkeys=await database.collection("admin_passkeys").find({adminId:admin.id}).toArray();
      res.setHeader("Cache-Control","no-store");
      // Recovery must force a fresh authenticator even if cleanup of old passkeys
      // was interrupted after the recovery code had already been consumed.
      if(credential.passkeyEnrollmentRequired===true){
        return res.json({passkeySetupRequired:true,token:adminTokenFor({...admin,mfaSetupOnly:true}),admin:{email:admin.email,name:admin.name}});
      }
      if(!passkeys.length){
        return res.json({passkeySetupRequired:true,token:adminTokenFor({...admin,mfaSetupOnly:true}),admin:{email:admin.email,name:admin.name}});
      }
      const options=await generateAuthenticationOptions({rpID,userVerification:"required",allowCredentials:passkeys.map(item=>({id:item.credentialId,transports:item.transports||[]}))});
      const challengeId=randomUUID();
      await database.collection("admin_webauthn_challenges").insertOne({id:challengeId,adminId:admin.id,authVersion:admin.authVersion,type:"authentication",challenge:options.challenge,createdAt:new Date(),expiresAt:new Date(Date.now()+5*60*1000)});
      return res.json({passkeyRequired:true,challengeId,options});
    } catch(error) {
      console.error("Admin sign-in failed:",error?.message||error);
      res.status(500).json({error:"Unable to sign in to administration."});
    }
  });


  app.post("/api/admin/auth/passkeys/login/verify",adminRateLimit,adminRouteGuard,async(req,res)=>{
    try{
      const challengeId=String(req.body?.challengeId||"");
      const response=req.body?.response;
      if(!challengeId||!response?.id)return res.status(400).json({error:"The passkey challenge is invalid or expired."});
      const database=await db();
      const challenge=await database.collection("admin_webauthn_challenges").findOneAndDelete({id:challengeId,type:"authentication",expiresAt:{$gt:new Date()}});
      if(!challenge)return res.status(401).json({error:"The passkey challenge is invalid or expired."});
      const credential=await database.collection("admin_credentials").findOne({id:challenge.adminId});
      if(!credential||credential.isActive===false||credential.disabled===true||credential.status==="suspended"||Number(credential.authVersion||0)!==Number(challenge.authVersion||0))return res.status(401).json({error:"Administrator account is unavailable. Sign in again."});
      const passkey=await database.collection("admin_passkeys").findOne({adminId:credential.id,credentialId:String(response.id)});
      if(!passkey)return res.status(401).json({error:"The passkey could not be verified."});
      const verification=await verifyAuthenticationResponse({
        response,expectedChallenge:challenge.challenge,expectedOrigin,expectedRPID:rpID,requireUserVerification:true,
        credential:{id:passkey.credentialId,publicKey:Buffer.from(passkey.publicKey),counter:Number(passkey.counter||0),transports:passkey.transports||[]}
      });
      if(!verification.verified)return res.status(401).json({error:"The passkey could not be verified."});
      const now=new Date();
      await database.collection("admin_passkeys").updateOne({id:passkey.id,adminId:credential.id},{$set:{counter:verification.authenticationInfo.newCounter,lastUsedAt:now}});
      await database.collection("admin_credentials").updateOne({id:credential.id,authVersion:challenge.authVersion},{$set:{lastLoginAt:now}});
      res.setHeader("Cache-Control","no-store");
      return res.json({token:adminTokenFor({id:credential.id,email:credential.email,name:credential.name||"QuickCart Admin",authVersion:Number(credential.authVersion||0)}),admin:{email:credential.email,name:credential.name||"QuickCart Admin"}});
    }catch(error){console.error("Admin passkey authentication failed:",error?.message||error);return res.status(401).json({error:"Passkey authentication failed. Try signing in again."});}
  });

  app.post("/api/admin/auth/passkeys/recover",adminRateLimit,adminRouteGuard,async(req,res)=>{
    try{
      const email=normalizeEmail(req.body?.email);
      const password=String(req.body?.password||"");
      const suppliedCode=String(req.body?.recoveryCode||"").trim().replaceAll("-","").toUpperCase();
      if(!email||!password||password.length>128||!/^[A-F0-9]{32}$/.test(suppliedCode))return res.status(401).json({error:"The administrator credentials or recovery code are invalid."});
      const database=await db();
      const credential=email===configuredEmail
        ? await getPrimaryAdminCredential(database)
        : await database.collection("admin_credentials").findOne({email});
      const unavailable=!credential||credential.isActive===false||credential.disabled===true||
        Boolean(credential.suspendedAt)||Boolean(credential.deletedAt)||
        Boolean(credential.status&&credential.status!=="active");
      const passwordMatches=credential?.passwordHash?await bcrypt.compare(password,credential.passwordHash).catch(()=>false):false;
      if(unavailable||!passwordMatches)return res.status(401).json({error:"The administrator credentials or recovery code are invalid."});
      const codeHash=hashValue(suppliedCode);
      const now=new Date();
      const consumed=await database.collection("admin_credentials").updateOne(
        {id:credential.id,email:credential.email,authVersion:Number(credential.authVersion||0),passkeyRecoveryCodeHashes:codeHash,isActive:{$ne:false},disabled:{$ne:true},status:{$ne:"suspended"},suspendedAt:{$exists:false},deletedAt:{$exists:false}},
        {$pull:{passkeyRecoveryCodeHashes:codeHash},$inc:{authVersion:1},$set:{passkeyRecoveryAt:now,passkeyEnrollmentRequired:true}}
      );
      if(!consumed.matchedCount)return res.status(401).json({error:"The administrator credentials or recovery code are invalid."});
      await database.collection("admin_passkeys").deleteMany({adminId:credential.id});
      await database.collection("admin_webauthn_challenges").deleteMany({adminId:credential.id});
      try{
        await database.collection("admin_audit_events").insertOne({actorId:credential.id,actorEmail:credential.email,action:"admin.passkey.recovery",targetId:credential.id,details:{method:"single-use-recovery-code",oldPasskeysRevoked:true},createdAt:now});
      }catch(auditError){console.error("Administrator passkey recovery audit write failed:",auditError?.message||auditError);}
      res.setHeader("Cache-Control","no-store");
      return res.json({passkeySetupRequired:true,token:adminTokenFor({id:credential.id,email:credential.email,name:credential.name||"QuickCart Admin",authVersion:Number(credential.authVersion||0)+1,mfaSetupOnly:true}),message:"Recovery accepted. Register a new passkey before accessing administration."});
    }catch(error){console.error("Admin passkey recovery failed:",error?.message||error);return res.status(500).json({error:"Unable to recover administrator access. Try again."});}
  });

  app.post("/api/admin/auth/passkeys/registration/options",adminRateLimit,adminRouteGuard,adminEnrollmentAuth,async(req,res)=>{
    try{
      const database=await db();
      const passkeys=await database.collection("admin_passkeys").find({adminId:req.admin.id}).toArray();
      const options=await generateRegistrationOptions({
        rpName:"QuickCart Administration",rpID,userID:Buffer.from(String(req.admin.id)),
        userName:req.admin.email,userDisplayName:req.admin.name||"QuickCart Administrator",
        attestationType:"none",authenticatorSelection:{residentKey:"required",userVerification:"required"},
        excludeCredentials:passkeys.map(item=>({id:item.credentialId,transports:item.transports||[]})),
        supportedAlgorithmIDs:[-7,-257]
      });
      const challengeId=randomUUID();
      await database.collection("admin_webauthn_challenges").insertOne({id:challengeId,adminId:req.admin.id,authVersion:Number(req.admin.authVersion||0),type:"registration",challenge:options.challenge,createdAt:new Date(),expiresAt:new Date(Date.now()+5*60*1000)});
      res.setHeader("Cache-Control","no-store");
      return res.json({challengeId,options});
    }catch(error){console.error("Admin passkey registration options failed:",error?.message||error);return res.status(500).json({error:"Unable to prepare passkey registration."});}
  });

  app.post("/api/admin/auth/passkeys/registration/verify",adminRateLimit,adminRouteGuard,adminEnrollmentAuth,async(req,res)=>{
    try{
      const challengeId=String(req.body?.challengeId||"");
      const response=req.body?.response;
      if(!challengeId||!response?.id)return res.status(400).json({error:"The passkey registration challenge is invalid or expired."});
      const database=await db();
      const challenge=await database.collection("admin_webauthn_challenges").findOneAndDelete({id:challengeId,adminId:req.admin.id,type:"registration",expiresAt:{$gt:new Date()}});
      if(!challenge||Number(challenge.authVersion||0)!==Number(req.admin.authVersion||0))return res.status(401).json({error:"The passkey registration challenge is invalid or expired."});
      const verification=await verifyRegistrationResponse({response,expectedChallenge:challenge.challenge,expectedOrigin,expectedRPID:rpID,requireUserVerification:true,supportedAlgorithmIDs:[-7,-257]});
      if(!verification.verified||!verification.registrationInfo?.credential)return res.status(400).json({error:"The authenticator registration could not be verified."});
      const credential=verification.registrationInfo.credential;
      const adminCredential=await database.collection("admin_credentials").findOne({id:req.admin.id});
      if(!adminCredential||Number(adminCredential.authVersion||0)!==Number(req.admin.authVersion||0))return res.status(401).json({error:"The administrator session changed. Sign in again and retry passkey setup."});
      // If recovery cleanup was interrupted, remove every old authenticator before
      // accepting the replacement. The enrollment-only session remains restricted.
      if(adminCredential.passkeyEnrollmentRequired===true){
        await database.collection("admin_passkeys").deleteMany({adminId:req.admin.id});
      }
      const passkey={id:randomUUID(),adminId:req.admin.id,credentialId:credential.id,publicKey:Buffer.from(credential.publicKey),counter:credential.counter,transports:response.response?.transports||[],deviceType:verification.registrationInfo.credentialDeviceType,backedUp:verification.registrationInfo.credentialBackedUp,createdAt:new Date()};
      const recoveryCodes=Array.from({length:10},()=>randomBytes(16).toString("hex").toUpperCase().match(/.{1,4}/g).join("-"));
      await database.collection("admin_passkeys").insertOne(passkey);
      const enrolled=await database.collection("admin_credentials").updateOne(
        {id:req.admin.id,authVersion:req.admin.authVersion,isActive:{$ne:false},disabled:{$ne:true},status:{$ne:"suspended"},suspendedAt:{$exists:false},deletedAt:{$exists:false}},
        {$inc:{authVersion:1},$set:{passkeyEnrolledAt:new Date(),passkeyEnrollmentRequired:false,passkeyRecoveryCodeHashes:recoveryCodes.map(code=>hashValue(code.replaceAll("-","")))}}
      );
      if(!enrolled.matchedCount){
        await database.collection("admin_passkeys").deleteOne({id:passkey.id,adminId:req.admin.id});
        return res.status(409).json({error:"The administrator session changed. Sign in again and retry passkey setup."});
      }
      res.setHeader("Cache-Control","no-store");
      return res.status(201).json({message:"Passkey registered. Save these one-time recovery codes offline; they will not be shown again.",recoveryCodes});
    }catch(error){console.error("Admin passkey registration failed:",error?.message||error);return res.status(400).json({error:"Passkey registration failed. Try again with a supported authenticator."});}
  });

  app.post("/api/admin/auth/forgot-password",adminRateLimit,adminRouteGuard,async(req,res)=>{
    const generic=()=>res.status(200).json({message:genericRecoveryMessage});
    try {
      const email=normalizeEmail(req.body?.email);
      if(!email||email!==configuredEmail)return generic();
      if(!process.env.ADMIN_JWT_SECRET){console.warn("Admin password recovery skipped: dedicated admin signing secret is unavailable.");return generic();}
      if(!sendAdminPasswordResetEmail){console.warn("Admin password recovery skipped: email sender is unavailable.");return generic();}
      const database=await db();
      const activeCredential=await getPrimaryAdminCredential(database);
      if(!activeCredential?.passwordHash||normalizeEmail(activeCredential.email)!==email){console.warn("Admin password recovery skipped: primary administrator database record is missing or does not match the configured identity.");return generic();}
      const now=new Date();
      const ipHash=hashValue(req.ip||req.headers["x-forwarded-for"]||"unknown");
      const emailHash=hashValue(email);
      const attempts=database.collection("admin_password_reset_attempts");
      await attempts.deleteMany({createdAt:{$lte:new Date(now.getTime()-24*60*60*1000)}});
      const recent=await attempts.countDocuments({createdAt:{$gt:new Date(now.getTime()-60*60*1000)},$or:[{emailHash},{ipHash}]});
      if(recent>=5){console.warn("Admin password recovery throttled.",{scope:"email-or-ip"});return generic();}
      await attempts.insertOne({emailHash,ipHash,createdAt:now});
      const rawToken=randomBytes(32).toString("hex");
      const tokenHash=hashValue(rawToken);
      const expiresAt=new Date(now.getTime()+15*60*1000);
      await database.collection("admin_password_resets").deleteMany({id:"primary-admin"});
      await database.collection("admin_password_resets").insertOne({id:"primary-admin",tokenHash,createdAt:now,expiresAt});
      const base=String(frontendUrl||"https://quick-cart-ad3n1x.vercel.app").replace(/\/$/,"");
      const resetUrl=base+"/admin/reset-password?token="+encodeURIComponent(rawToken);
      try {
        const delivery=await sendAdminPasswordResetEmail(email,resetUrl);
        console.info("Admin password reset email accepted by Brevo.",{messageId:delivery?.messageId||null});
      } catch(deliveryError) {
        // A rejected/failed email must not leave a token that the admin never received.
        await database.collection("admin_password_resets").deleteMany({id:"primary-admin",tokenHash});
        console.error("Admin password reset email delivery failed.",{statusCode:deliveryError?.statusCode||null,code:deliveryError?.code||null,message:deliveryError?.message||"Unknown Brevo delivery error"});
        throw deliveryError;
      }
      return generic();
    } catch(error) {
      console.error("Admin password recovery request failed.",{statusCode:error?.statusCode||null,code:error?.code||null,message:error?.message||"Unknown recovery error"});
      return generic();
    }
  });

  app.post("/api/admin/auth/reset-password",adminRateLimit,adminRouteGuard,async(req,res)=>{
    try {
      const token=String(req.body?.token||"");
      const password=String(req.body?.password||"");
      if(!/^[a-f0-9]{64}$/i.test(token))return res.status(400).json({error:"This reset link is invalid or has expired.",code:"ADMIN_RESET_INVALID"});
      if(password.length<14||password.length>128)return res.status(400).json({error:"Choose a password between 14 and 128 characters.",code:"ADMIN_PASSWORD_POLICY"});
      const database=await db();
      const credential=await database.collection("admin_credentials").findOne({id:"primary-admin",email:configuredEmail});
      if(!credential?.passwordHash)return res.status(400).json({error:"The administrator account is not initialized. Request a new link after setup.",code:"ADMIN_ACCOUNT_NOT_INITIALIZED"});
      const now=new Date();
      const tokenHash=hashValue(token);
      const reset=await database.collection("admin_password_resets").findOneAndDelete({id:"primary-admin",tokenHash,expiresAt:{$gt:now}});
      if(!reset)return res.status(400).json({error:"This reset link is invalid, expired, or has already been used.",code:"ADMIN_RESET_INVALID"});
      const passwordHash=await bcrypt.hash(password,12);
      const passwordChangedAt=new Date(Math.floor(now.getTime()/1000)*1000);
      const update=await database.collection("admin_credentials").updateOne(
        {id:"primary-admin",email:configuredEmail},
        {$set:{passwordHash,passwordChangedAt},$inc:{authVersion:1}}
      );
      if(!update.matchedCount)return res.status(409).json({error:"The administrator account changed. Request a new reset link.",code:"ADMIN_ACCOUNT_CHANGED"});
      await database.collection("admin_password_resets").deleteMany({id:"primary-admin"});
      res.setHeader("Cache-Control","no-store");
      return res.json({message:"Your administrator password has been updated. You can now sign in with your new password."});
    } catch(error) {
      console.error("Admin password reset failed:",error?.message||error);
      return res.status(500).json({error:"Unable to reset the administrator password. Request a new link and try again."});
    }
  });

  // Returns only the caller's own identity and effective permissions. Every administrator role needs this to render
  // its permitted workspace; role-specific data stays behind the permission guards on the routes below.
  app.get("/api/admin/auth/me",adminRateLimit,adminRouteGuard,adminAuth,(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.json({admin:{id:req.admin.id,email:req.admin.email,name:req.admin.name||"QuickCart Admin",role:req.admin.role,permissions:req.admin.permissions}});
  });

  app.get("/api/admin/overview",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission("platform:overview:read"),async(req,res)=>{
    try {
      const database=await db();
      const [buyers,sellers,stores,products,orders,recentStores,recentOrders]=await Promise.all([
        database.collection("customer_users").countDocuments({}),
        database.collection("users").countDocuments({}),
        database.collection("stores").countDocuments({}),
        database.collection("products").countDocuments({}),
        database.collection("orders").countDocuments({}),
        database.collection("stores").find({}).sort({createdAt:-1}).limit(8).project({id:1,storeName:1,slug:1,userId:1,createdAt:1}).toArray(),
        database.collection("orders").find({}).sort({createdAt:-1}).limit(10).project({id:1,storeId:1,status:1,total:1,createdAt:1,fulfillment:1}).toArray()
      ]);
      const ownerIds=[...new Set(recentStores.map(store=>store.userId).filter(Boolean))];
      const owners=await database.collection("users").find({id:{$in:ownerIds}}).project({id:1,name:1,email:1}).toArray();
      const ownerById=new Map(owners.map(owner=>[owner.id,{name:owner.name||"Seller",email:owner.email||""}]));
      res.setHeader("Cache-Control","no-store");
      res.json({admin:{name:req.admin.name||"QuickCart Admin",email:req.admin.email,role:req.admin.role,permissions:req.admin.permissions},metrics:{buyers,sellers,stores,products,orders},recentStores:recentStores.map(store=>({id:store.id,name:store.storeName||"Untitled store",slug:store.slug||"",createdAt:store.createdAt||null,owner:ownerById.get(store.userId)||{name:"Unknown seller",email:""}})),recentOrders:recentOrders.map(order=>({id:order.id,status:order.status||"unknown",total:Number(order.total||0),createdAt:order.createdAt||null,fulfillment:order.fulfillment||"unknown"}))});
    } catch(error) {
      console.error("Admin overview failed:",error?.message||error);
      res.status(500).json({error:"Unable to load platform overview.",code:"ADMIN_OVERVIEW_FAILED"});
    }
  });

  // Staff invitations are single-use, hashed at rest, and cannot create owner accounts.
  const staffRoles=new Set(["security_admin","operations_admin","support_agent","auditor"]);
  const auditAdminAction=async(database,actor,action,targetId,details={})=>{
    try{await database.collection("admin_audit_events").insertOne({actorId:actor.id,actorEmail:actor.email,action,targetId,details,createdAt:new Date()});}
    catch(error){console.error("Admin audit event could not be recorded.",error?.message||error);}
  };

  app.get("/api/admin/staff",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission("admin:staff:manage"),async(_req,res)=>{
    try{
      const database=await db();
      const staff=await database.collection("admin_credentials").find({id:{$ne:"primary-admin"}})
        .project({id:1,email:1,name:1,role:1,status:1,isActive:1,disabled:1,createdAt:1,lastLoginAt:1,authVersion:1})
        .sort({createdAt:-1}).limit(200).toArray();
      const invitations=await database.collection("admin_staff_invitations").find({acceptedAt:{$exists:false},expiresAt:{$gt:new Date()}})
        .project({id:1,email:1,role:1,createdAt:1,expiresAt:1}).sort({createdAt:-1}).limit(100).toArray();
      res.setHeader("Cache-Control","no-store");
      return res.json({staff:staff.map(({authVersion,...item})=>({...item,active:item.isActive!==false&&item.disabled!==true&&item.status!=="suspended"})),invitations});
    }catch(error){console.error("Admin staff list failed:",error?.message||error);return res.status(500).json({error:"Unable to load administrator staff."});}
  });

  app.post("/api/admin/staff/invitations",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission("admin:staff:manage"),async(req,res)=>{
    try{
      const email=normalizeEmail(req.body?.email);
      const role=String(req.body?.role||"").toLowerCase();
      const name=String(req.body?.name||"").trim().slice(0,100);
      if(!isValidAdminEmail(email))return res.status(400).json({error:"Enter a valid staff email address."});
      if(!staffRoles.has(role))return res.status(400).json({error:"Choose an allowed staff role. Owner access cannot be granted through invitations."});
      if(email===configuredEmail)return res.status(409).json({error:"The primary owner account cannot be invited as staff."});
      if(!sendAdminInvitationEmail)return res.status(503).json({error:"Administrator invitation email is not configured."});
      const database=await db();
      const existing=await database.collection("admin_credentials").findOne({email});
      if(existing)return res.status(409).json({error:"An administrator account already uses this email address."});
      const now=new Date();
      await database.collection("admin_staff_invitations").deleteMany({email,acceptedAt:{$exists:false}});
      const token=randomBytes(32).toString("hex");
      const invitation={id:randomUUID(),email,name,role,tokenHash:hashValue(token),invitedBy:req.admin.id,createdAt:now,expiresAt:new Date(now.getTime()+24*60*60*1000)};
      await database.collection("admin_staff_invitations").insertOne(invitation);
      const base=String(frontendUrl||"https://quick-cart-ad3n1x.vercel.app").replace(/\/$/,"");
      const inviteUrl=base+"/admin/accept-invitation?token="+encodeURIComponent(token);
      try{await sendAdminInvitationEmail(email,inviteUrl,role,name);}
      catch(deliveryError){
        await database.collection("admin_staff_invitations").deleteOne({id:invitation.id,tokenHash:invitation.tokenHash});
        throw deliveryError;
      }
      await auditAdminAction(database,req.admin,"staff.invitation.created",invitation.id,{email,role});
      return res.status(201).json({message:"Invitation sent. It expires in 24 hours.",invitation:{id:invitation.id,email,role,expiresAt:invitation.expiresAt}});
    }catch(error){console.error("Admin staff invitation failed:",error?.message||error);return res.status(500).json({error:"Unable to send the administrator invitation."});}
  });

  app.post("/api/admin/auth/accept-invitation",adminRateLimit,adminRouteGuard,async(req,res)=>{
    try{
      const token=String(req.body?.token||"");
      const password=String(req.body?.password||"");
      if(!/^[a-f0-9]{64}$/i.test(token))return res.status(400).json({error:"This invitation is invalid or has expired."});
      if(password.length<14||password.length>128)return res.status(400).json({error:"Choose a password between 14 and 128 characters."});
      const database=await db();
      const now=new Date();
      const tokenHash=hashValue(token);
      const invitation=await database.collection("admin_staff_invitations").findOne({tokenHash,acceptedAt:{$exists:false},expiresAt:{$gt:now}});
      if(!invitation||!staffRoles.has(invitation.role))return res.status(400).json({error:"This invitation is invalid or has expired."});
      const claim=await database.collection("admin_staff_invitations").updateOne(
        {id:invitation.id,tokenHash,acceptedAt:{$exists:false},expiresAt:{$gt:now}},
        {$set:{acceptedAt:now}}
      );
      if(!claim.modifiedCount)return res.status(409).json({error:"This invitation has already been used."});
      try{
        await database.collection("admin_credentials").insertOne({
          id:randomUUID(),email:invitation.email,name:invitation.name||"QuickCart Staff",
          passwordHash:await bcrypt.hash(password,12),role:invitation.role,status:"active",
          isActive:true,authVersion:0,createdAt:now,invitedBy:invitation.invitedBy
        });
      }catch(error){
        if(error?.code===11000)return res.status(409).json({error:"An administrator account already exists for this email."});
        await database.collection("admin_staff_invitations").updateOne({id:invitation.id,acceptedAt:now},{$unset:{acceptedAt:""}});
        throw error;
      }
      await database.collection("admin_staff_invitations").deleteOne({id:invitation.id});
      return res.status(201).json({message:"Your administrator account is active. Sign in to continue."});
    }catch(error){console.error("Admin invitation acceptance failed:",error?.message||error);return res.status(500).json({error:"Unable to activate this administrator account."});}
  });

  app.delete("/api/admin/staff/invitations/:id",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission("admin:staff:manage"),async(req,res)=>{
    try{
      const database=await db();
      const result=await database.collection("admin_staff_invitations").deleteOne({id:String(req.params.id||"")});
      if(!result.deletedCount)return res.status(404).json({error:"Invitation not found."});
      await auditAdminAction(database,req.admin,"staff.invitation.revoked",String(req.params.id));
      return res.json({message:"Invitation revoked."});
    }catch(error){console.error("Admin invitation revocation failed:",error?.message||error);return res.status(500).json({error:"Unable to revoke invitation."});}
  });

  app.patch("/api/admin/staff/:id",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission("admin:staff:manage"),async(req,res)=>{
    try{
      const id=String(req.params.id||"");
      if(!id||id==="primary-admin"||id===req.admin.id)return res.status(400).json({error:"The primary owner and your current account cannot be changed here."});
      const database=await db();
      const staff=await database.collection("admin_credentials").findOne({id});
      if(!staff)return res.status(404).json({error:"Staff account not found."});
      if(staffRoles.has(String(staff.role||"").toLowerCase())===false)return res.status(403).json({error:"This account is not a managed staff account."});
      const update={$inc:{authVersion:1},$set:{updatedAt:new Date()}};
      if(req.body?.role!==undefined){
        const role=String(req.body.role).toLowerCase();
        if(!staffRoles.has(role))return res.status(400).json({error:"Owner access cannot be assigned through staff management."});
        update.$set.role=role;
      }
      if(req.body?.active!==undefined){
        if(typeof req.body.active!=="boolean")return res.status(400).json({error:"Active must be true or false."});
        update.$set.isActive=req.body.active;
        update.$set.status=req.body.active?"active":"suspended";
        if(!req.body.active)update.$set.suspendedAt=new Date();
        else update.$unset={suspendedAt:"",disabled:""};
      }
      const changed=await database.collection("admin_credentials").updateOne({id,role:staff.role},update);
      if(!changed.modifiedCount)return res.status(409).json({error:"The staff account changed. Refresh and try again."});
      await auditAdminAction(database,req.admin,"staff.account.updated",id,{role:update.$set.role||staff.role,active:req.body?.active});
      return res.json({message:"Staff account updated. Existing sessions have been revoked."});
    }catch(error){console.error("Admin staff update failed:",error?.message||error);return res.status(500).json({error:"Unable to update staff account."});}
  });
}
