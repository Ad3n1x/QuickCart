import test from "node:test";
import assert from "node:assert/strict";
import { createDistributedRateLimiter } from "../../server/src/middleware/rate-limit.js";
function createHarness(){
 const buckets=new Map();
 const db=async()=>({collection(){return{async findOneAndUpdate(filter,update){const key=filter.key+":"+filter.window,count=(buckets.get(key)||0)+update.$inc.count;buckets.set(key,count);return{count};}};}});
 return{limiter:createDistributedRateLimiter({db,now:()=>1800000000000})};
}
async function run(limiter,ip,path){
 const headers={},response={statusCode:200,body:null,setHeader(name,value){headers[name]=value;},status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};
 let nextCalled=false;await limiter({ip,path,socket:{}},response,()=>{nextCalled=true;});return{response,headers,nextCalled};
}
test("distributed limiter blocks checkout requests after the shared quota",async()=>{
 const{limiter}=createHarness();for(let i=0;i<15;i++)assert.equal((await run(limiter,"203.0.113.10","/api/orders")).nextCalled,true);
 const blocked=await run(limiter,"203.0.113.10","/api/orders");assert.equal(blocked.nextCalled,false);assert.equal(blocked.response.statusCode,429);assert.equal(blocked.response.body.code,"RATE_LIMITED");assert.ok(Number(blocked.headers["Retry-After"])>0);
});
test("distributed limiter isolates client IPs and ignores routes without a policy",async()=>{
 const{limiter}=createHarness();for(let i=0;i<15;i++)await run(limiter,"203.0.113.10","/api/orders");
 assert.equal((await run(limiter,"203.0.113.11","/api/orders")).nextCalled,true);
 const ordinary=await run(limiter,"203.0.113.10","/api/products");assert.equal(ordinary.nextCalled,true);assert.equal(ordinary.response.statusCode,200);
});
test("distributed limiter fails closed when its shared store is unavailable",async()=>{
 const limiter=createDistributedRateLimiter({db:async()=>{throw new Error("database unavailable");}});
 const result=await run(limiter,"203.0.113.12","/api/orders");assert.equal(result.nextCalled,false);assert.equal(result.response.statusCode,503);assert.equal(result.response.body.code,"RATE_LIMIT_UNAVAILABLE");
});
