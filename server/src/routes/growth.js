const clean=value=>String(value??"").trim();
const stages=new Set(["discovered","contacted","interested","demo","onboarded","not-fit"]);
const categories=new Set(["Fashion","Beauty","Electronics","Food & groceries","Home & lifestyle","Health & wellness","Books & stationery","Other"]);
const states=new Set(["Abia","Adamawa","Akwa Ibom","Anambra","Bauchi","Bayelsa","Benue","Borno","Cross River","Delta","Ebonyi","Edo","Ekiti","Enugu","FCT","Gombe","Imo","Jigawa","Kaduna","Kano","Katsina","Kebbi","Kogi","Kwara","Lagos","Nasarawa","Niger","Ogun","Ondo","Osun","Oyo","Plateau","Rivers","Sokoto","Taraba","Yobe","Zamfara"]);

export function registerGrowthRoutes(app,{db,adminAuth,randomUUID,now}) {
  const collection=async()=> (await db()).collection("sellerProspects");
  app.get("/api/admin/growth/prospects",adminAuth,async(req,res)=>{
    try{
      const q=clean(req.query.q).slice(0,100),stage=clean(req.query.stage);
      const filter={},safeQuery=q.replace(/[.*+?^${}()|[\\]\\\\]/g,"\\\\const filter={};
      if(stages.has(stage))filter.status=stage;
      if(q)filter.$or=[{businessName:{$regex:q.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),$options:"i"}},{state:{$regex:q,$options:"i"}},{category:{$regex:q,$options:"i"}},{source:{$regex:q,$options:"i"}}];");
      if(stages.has(stage))filter.status=stage;
      if(q)filter.$or=[{businessName:{$regex:safeQuery,$options:"i"}},{state:{$regex:safeQuery,$options:"i"}},{category:{$regex:safeQuery,$options:"i"}},{source:{$regex:safeQuery,$options:"i"}}];
      const c=await collection();
      const [prospects,total,byStage]=await Promise.all([
        c.find(filter).sort({updatedAt:-1,createdAt:-1}).limit(200).project({}).toArray(),
        c.countDocuments({}),
        c.aggregate([{$group:{_id:"$status",count:{$sum:1}}}]).toArray()
      ]);
      res.setHeader("Cache-Control","no-store");
      res.json({prospects:prospects.map(({_id,...p})=>p),metrics:{total,byStage:Object.fromEntries(byStage.map(x=>[x._id,x.count])),followUpAllowed:await c.countDocuments({followUpConsent:true,status:{$nin:["onboarded","not-fit"]}})}});
    }catch(error){console.error("Growth prospects read failed:",error?.message||error);res.status(500).json({error:"Unable to load seller prospects."});}
  });
  app.post("/api/admin/growth/prospects",adminAuth,async(req,res)=>{
    try{
      const businessName=clean(req.body?.businessName),category=clean(req.body?.category),state=clean(req.body?.state),source=clean(req.body?.source),publicUrl=clean(req.body?.publicUrl),contactMethod=clean(req.body?.contactMethod),contactValue=clean(req.body?.contactValue),notes=clean(req.body?.notes);
      if(businessName.length<2||businessName.length>100)return res.status(400).json({error:"Business name must be between 2 and 100 characters."});
      if(!categories.has(category)||!states.has(state))return res.status(400).json({error:"Choose a valid category and Nigerian state."});
      if(!source||source.length>80)return res.status(400).json({error:"Add where this business was discovered."});
      if(publicUrl&&!/^https:\/\//i.test(publicUrl))return res.status(400).json({error:"Business page links must use HTTPS."});
      if(contactValue.length>160||notes.length>1200)return res.status(400).json({error:"Contact details or notes are too long."});
      if(contactMethod&&!["WhatsApp","Email","Instagram","Website","Other"].includes(contactMethod))return res.status(400).json({error:"Choose a valid contact method."});
      const followUpConsent=req.body?.followUpConsent===true;
      if(followUpConsent&&(!contactValue||!contactMethod))return res.status(400).json({error:"Record a contact method and detail before recording follow-up permission."});
      const timestamp=now(),prospect={id:randomUUID(),businessName,category,state,source,publicUrl,contactMethod,contactValue,followUpConsent,...(followUpConsent?{followUpConsentAt:timestamp,followUpConsentBy:req.admin.email}:{}),status:"discovered",notes,createdAt:timestamp,updatedAt:timestamp,createdBy:req.admin.email};
      const c=await collection();await c.insertOne(prospect);res.status(201).json({prospect});
    }catch(error){console.error("Growth prospect create failed:",error?.message||error);res.status(500).json({error:"Unable to save this prospect."});}
  });
  app.patch("/api/admin/growth/prospects/:id",adminAuth,async(req,res)=>{
    try{
      const c=await collection(),current=await c.findOne({id:req.params.id});
      if(!current)return res.status(404).json({error:"Prospect not found."});
      const updates={updatedAt:now(),updatedBy:req.admin.email};
      if(req.body?.status!==undefined){const status=clean(req.body.status);if(!stages.has(status))return res.status(400).json({error:"Choose a valid pipeline stage."});updates.status=status;}
      if(req.body?.notes!==undefined){const notes=clean(req.body.notes);if(notes.length>1200)return res.status(400).json({error:"Notes must be 1,200 characters or fewer."});updates.notes=notes;}
      if(req.body?.followUpConsent!==undefined){updates.followUpConsent=req.body.followUpConsent===true;if(updates.followUpConsent){updates.followUpConsentAt=now();updates.followUpConsentBy=req.admin.email;}else{updates.followUpConsentRevokedAt=now();updates.followUpConsentRevokedBy=req.admin.email;}}
      if(req.body?.contactValue!==undefined)updates.contactValue=clean(req.body.contactValue).slice(0,160);
      if(req.body?.contactMethod!==undefined){const method=clean(req.body.contactMethod);if(method&&!["WhatsApp","Email","Instagram","Website","Other"].includes(method))return res.status(400).json({error:"Choose a valid contact method."});updates.contactMethod=method;}
      if(updates.followUpConsent===true&&!(updates.contactValue??current.contactValue))return res.status(400).json({error:"A contact detail is required before follow-up permission can be recorded."});
      await c.updateOne({id:req.params.id},{$set:updates});const prospect=await c.findOne({id:req.params.id},{projection:{_id:0}});res.json({prospect});
    }catch(error){console.error("Growth prospect update failed:",error?.message||error);res.status(500).json({error:"Unable to update this prospect."});}
  });
  app.delete("/api/admin/growth/prospects/:id",adminAuth,async(req,res)=>{
    try{const result=await (await collection()).deleteOne({id:req.params.id});if(!result.deletedCount)return res.status(404).json({error:"Prospect not found."});res.json({deleted:true});}
    catch(error){console.error("Growth prospect delete failed:",error?.message||error);res.status(500).json({error:"Unable to delete this prospect."});}
  });
}
