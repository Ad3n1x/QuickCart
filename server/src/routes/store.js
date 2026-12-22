export function registerStoreRoutes(app,{db,auth,planFor,planStoreLimit,slugify,randomUUID,now,getUserStore}) {
app.get('/api/me',auth,async(req,res)=>{const database=await db();const user=await database.collection('users').findOne({id:req.user.sub},{projection:{passwordHash:0}});if(!user)return res.status(404).json({error:'User not found.'});const stores=await database.collection('stores').find({userId:user.id}).sort({createdAt:1}).toArray();res.json({user,store:stores[0]||null,stores});});
app.post('/api/store',auth,async(req,res)=>{const database=await db(),stores=database.collection('stores');const user=await database.collection('users').findOne({id:req.user.sub});/* FREE LAUNCH: store limits are disabled. Original paid-tier limits remain in plans.js for later reactivation. */const name=String(req.body.storeName||'My Store'),slug=slugify(req.body.slug||name)||`store-${req.user.sub.slice(0,8)}`;if(await stores.findOne({slug}))return res.status(409).json({error:'That store URL is already in use.'});const store={id:randomUUID(),userId:req.user.sub,storeName:name,slug,tagline:String(req.body.tagline||'Shop with us'),vendorPhone:String(req.body.vendorPhone||''),deliveryFee:Number(req.body.deliveryFee||0),deliveryEnabled:req.body.deliveryEnabled===true,primaryColor:String(req.body.primaryColor||'#12392d'),logo:'',paymentDetails:'',whatsappOrderNotificationsEnabled:false,deliveryZones:[],discounts:[],createdAt:now()};await stores.insertOne(store);res.status(201).json({store});});
app.put('/api/store',auth,async(req,res)=>{const database=await db(),stores=database.collection('stores'),store=await getUserStore(database,req);if(!store)return res.status(404).json({error:'Store not found.'});const allowed=['storeName','slug','tagline','vendorPhone','deliveryFee','deliveryEnabled','primaryColor','logo','paymentDetails','paymentQrUrl','whatsappOrderNotificationsEnabled','deliveryZones','discounts'],patch={};for(const key of allowed)if(req.body[key]!==undefined)patch[key]=req.body[key];if(patch.slug!==undefined){patch.slug=slugify(patch.slug);if(await stores.findOne({slug:patch.slug,id:{$ne:store.id}}))return res.status(409).json({error:'That store URL is already in use.'});}if(patch.deliveryFee!==undefined)patch.deliveryFee=Number(patch.deliveryFee);if(patch.deliveryEnabled!==undefined)patch.deliveryEnabled=patch.deliveryEnabled===true||patch.deliveryEnabled==='true';const updated=await stores.updateOne({id:store.id,userId:req.user.sub},{$set:patch});if(!updated.matchedCount)return res.status(404).json({error:'Store not found.'});res.json({store:await stores.findOne({id:store.id,userId:req.user.sub})});});
app.delete('/api/store',auth,async(req,res)=>{
 let database,store,deleteLock,storeDeleted=false;
 const restoreProducts=async()=>{
  if(!database||!store||!deleteLock)return;
  await database.collection("products").updateMany(
   {storeId:store.id,storeDeleteLock:deleteLock},
   {$set:{active:true},$unset:{storeDeleteLock:""}}
  );
 };
 try{
  database=await db();
  const stores=database.collection("stores"),requestedId=String(req.body?.storeId||req.headers['x-store-id']||"");
  store=requestedId?await stores.findOne({id:requestedId,userId:req.user.sub}):await getUserStore(database,req);
  if(!store)return res.status(404).json({error:"Store not found."});
  const orders=database.collection("orders");
  if(await orders.countDocuments({storeId:store.id}))return res.status(409).json({error:"This store has order history that must be retained. A store with orders cannot be permanently deleted.",code:"STORE_HAS_ORDER_HISTORY"});
  deleteLock=randomUUID();
  await database.collection("products").updateMany(
   {storeId:store.id,active:true},
   {$set:{active:false,storeDeleteLock:deleteLock}}
  );
  const [orderCount,reservationCount,embeddedReservation]=await Promise.all([
   orders.countDocuments({storeId:store.id}),
   database.collection("inventory_reservations").countDocuments({storeId:store.id,status:{$in:["pending","reserved"]}}),
   database.collection("products").findOne({storeId:store.id,"inventoryReservations.state":"reserved"})
  ]);
  if(orderCount||reservationCount||embeddedReservation){
   await restoreProducts();deleteLock=null;
   return res.status(409).json({error:orderCount?"This store received an order while deletion was starting. Keep the order history and try again later.":"This store has stock reserved by an order that is still being reconciled.",code:orderCount?"STORE_HAS_ORDER_HISTORY":"STORE_HAS_ACTIVE_RESERVATIONS"});
  }
  const result=await stores.deleteOne({id:store.id,userId:req.user.sub});
  if(!result.deletedCount){await restoreProducts();deleteLock=null;return res.status(404).json({error:"Store not found."});}
  storeDeleted=true;deleteLock=null;
  const cleanup=await Promise.allSettled([
   database.collection("products").deleteMany({storeId:store.id}),
   database.collection("discounts").deleteMany({storeId:store.id})
  ]);
  const cleanupPending=cleanup.some(result=>result.status==="rejected");
  if(cleanupPending)console.error("Store deleted but related-record cleanup is incomplete.");
  return res.json({deleted:true,storeId:store.id,cleanupPending});
 }catch(error){
  if(!storeDeleted)try{await restoreProducts()}catch{}
  console.error(error);return res.status(500).json({error:storeDeleted?"The store was deleted, but cleanup of related records is incomplete.":"Unable to delete the store."});
 }
});app.get('/api/products',auth,async(req,res)=>{const database=await db(),store=await getUserStore(database,req);if(!store)return res.json({products:[]});res.json({products:await database.collection('products').find({storeId:store.id}).sort({createdAt:-1}).toArray()});});
app.post('/api/products',auth,async(req,res)=>{const database=await db(),store=await getUserStore(database,req);if(!store)return res.status(400).json({error:'Create your store first.'});const name=String(req.body.name||'Product').trim()||'Product',price=Number(req.body.price),stock=Number(req.body.stock??0);if(!Number.isFinite(price)||price<0)return res.status(400).json({error:'Enter a valid non-negative product price.'});if(!Number.isInteger(stock)||stock<0)return res.status(400).json({error:'Enter a valid non-negative stock quantity.'});const product={id:randomUUID(),storeId:store.id,name,price,description:String(req.body.description||''),emoji:String(req.body.emoji||'🛍️'),visualType:req.body.visualType==='photos'?'photos':'emoji',stock,imageUrl:String(req.body.imageUrl||req.body.imageUrls?.[0]||''),imageUrls:Array.isArray(req.body.imageUrls)?req.body.imageUrls.slice(0,5).filter(x=>typeof x==='string'):[],variants:Array.isArray(req.body.variants)?req.body.variants:[],active:req.body.active!==false,createdAt:now()};await database.collection('products').insertOne(product);res.status(201).json({product});});
app.put('/api/products/:id',auth,async(req,res)=>{const database=await db(),store=await getUserStore(database,req);if(!store)return res.status(404).json({error:'Store not found.'});const products=database.collection('products'),current=await products.findOne({id:req.params.id,storeId:store.id});if(!current)return res.status(404).json({error:'Product not found.'});const allowed=['name','price','description','emoji','visualType','stock','imageUrl','imageUrls','variants','active'],patch={};for(const key of allowed)if(req.body[key]!==undefined)patch[key]=req.body[key];if(patch.name!==undefined)patch.name=String(patch.name).trim();if(!patch.name)delete patch.name;if(patch.price!==undefined){patch.price=Number(patch.price);if(!Number.isFinite(patch.price)||patch.price<0)return res.status(400).json({error:'Enter a valid non-negative product price.'});}if(patch.stock!==undefined){patch.stock=Number(patch.stock);if(!Number.isInteger(patch.stock)||patch.stock<0)return res.status(400).json({error:'Enter a valid non-negative stock quantity.'});}if(patch.imageUrls!==undefined){patch.imageUrls=Array.isArray(patch.imageUrls)?patch.imageUrls.slice(0,5).filter(x=>typeof x==='string'):[];patch.imageUrl=patch.imageUrls[0]||'';}if(patch.variants!==undefined)patch.variants=Array.isArray(patch.variants)?patch.variants:[];await products.updateOne({id:current.id,storeId:store.id},{$set:patch});res.json({product:await products.findOne({id:current.id,storeId:store.id})});});
app.delete('/api/products/:id',auth,async(req,res)=>{try{const database=await db(),store=await getUserStore(database,req);if(!store)return res.status(404).json({error:'Store not found.'});const products=database.collection('products'),current=await products.findOne({id:req.params.id,storeId:store.id});if(!current)return res.status(404).json({error:'Product not found.'});const embeddedReservation=(current.inventoryReservations||[]).some(reservation=>reservation?.state==='reserved'),ledgerReservation=await database.collection('inventory_reservations').findOne({storeId:store.id,productId:current.id,status:{$in:['pending','reserved']}});if(embeddedReservation||ledgerReservation)return res.status(409).json({error:'This product has orders with reserved stock. Complete or cancel those orders before deleting the product.',code:'PRODUCT_HAS_ACTIVE_RESERVATIONS'});const result=await products.deleteOne({id:current.id,storeId:store.id,'inventoryReservations.state':{$ne:'reserved'}});if(!result.deletedCount)return res.status(409).json({error:'The product changed before it could be deleted. Refresh and try again.'});return res.json({deleted:true});}catch(error){console.error('Product deletion failed:',error?.name||'DatabaseError');return res.status(503).json({error:'Unable to delete this product right now.'})}});
app.get('/api/marketplace',async(_req,res)=>{try{
 const database=await db();
 const products=await database.collection('products').find({active:true}).sort({createdAt:-1}).limit(300).toArray();
 const storeIds=[...new Set(products.map(p=>String(p.storeId||'')).filter(Boolean))];
 const stores=await database.collection('stores').find({id:{$in:storeIds}}).toArray();
 const byId=new Map(stores.map(s=>[String(s.id),s]));
 const whatsappConnections=storeIds.length?await database.collection('whatsapp_connections').find({storeId:{$in:storeIds}},{projection:{storeId:1,displayPhoneNumber:1,connectionType:1,status:1,tokenExpiresAt:1}}).toArray():[];
 const whatsappByStore=new Map(whatsappConnections.map(connection=>[String(connection.storeId),connection]));
 const publicStores=stores.map(s=>{const connection=whatsappByStore.get(String(s.id));const inboxConnected=Boolean(connection&&(!connection.status||connection.status==='connected')&&(!connection.tokenExpiresAt||new Date(connection.tokenExpiresAt).getTime()>Date.now()));return {id:s.id,storeName:s.storeName,slug:s.slug,tagline:s.tagline||'',logo:s.logo||'',bannerImage:s.bannerImage||'',deliveryEnabled:s.deliveryEnabled!==false,deliveryFee:Math.max(0,Number(s.deliveryFee||0)),vendorPhone:s.vendorPhone||'',whatsappPhone:inboxConnected?connection.displayPhoneNumber:(s.vendorPhone||''),whatsappInboxConnected:inboxConnected,productCount:products.filter(p=>String(p.storeId)===String(s.id)).length}});
 const publicProducts=products.filter(p=>byId.has(String(p.storeId))).map(p=>({id:p.id,storeId:p.storeId,name:p.name,price:Number(p.price||0),description:String(p.description||''),emoji:p.emoji||'🛍️',imageUrl:p.imageUrl||p.imageUrls?.[0]||'',imageUrls:Array.isArray(p.imageUrls)?p.imageUrls.slice(0,5):[],stock:Math.max(0,Number(p.stock||0)),category:p.category||'General',createdAt:p.createdAt,store:publicStores.find(s=>String(s.id)===String(p.storeId))}));
 res.setHeader('Cache-Control','public, max-age=30, stale-while-revalidate=120');
 res.json({stores:publicStores,products:publicProducts});
}catch(error){console.error(error);res.status(500).json({error:'Unable to load the marketplace.'});}});
app.get('/api/storefront/:slug',async(req,res)=>{const database=await db(),store=await database.collection('stores').findOne({slug:req.params.slug});if(!store)return res.status(404).json({error:'Store not found.'});const [products,whatsappConnection]=await Promise.all([database.collection('products').find({storeId:store.id,active:true}).sort({createdAt:-1}).toArray(),database.collection('whatsapp_connections').findOne({storeId:store.id},{projection:{displayPhoneNumber:1,connectionType:1,status:1,tokenExpiresAt:1}})]);const whatsappInboxConnected=Boolean(whatsappConnection&&(!whatsappConnection.status||whatsappConnection.status==='connected')&&(!whatsappConnection.tokenExpiresAt||new Date(whatsappConnection.tokenExpiresAt).getTime()>Date.now()));const publicStore={id:store.id,storeName:store.storeName,slug:store.slug,tagline:store.tagline,primaryColor:store.primaryColor,logo:store.logo,bannerImage:store.bannerImage||'',deliveryFee:store.deliveryFee,deliveryEnabled:store.deliveryEnabled!==false,vendorPhone:store.vendorPhone,whatsappPhone:whatsappInboxConnected?whatsappConnection.displayPhoneNumber:(store.vendorPhone||''),whatsappInboxConnected,paymentDetails:store.paymentDetails||'',paymentQrUrl:store.paymentQrUrl||'',deliveryZones:Array.isArray(store.deliveryZones)?store.deliveryZones:[]};res.json({store:publicStore,products});});
}
