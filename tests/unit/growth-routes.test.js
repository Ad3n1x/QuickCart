import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { randomUUID } from "node:crypto";
import { registerGrowthRoutes } from "../../server/src/routes/growth.js";

function createHarness(){
 const rows=[];
 const matches=(row,filter={})=>{
  if(filter.$or)return filter.$or.some(rule=>Object.entries(rule).every(([key,condition])=>condition?.$regex?new RegExp(condition.$regex,condition.$options).test(String(row[key]||"")):row[key]===condition));
  return Object.entries(filter).every(([key,value])=>value&&typeof value==="object"&&value.$nin? !value.$nin.includes(row[key]):row[key]===value);
 };
 const collection={
  find(filter){let result=rows.filter(row=>matches(row,filter));const chain={sort(){return chain},limit(n){result=result.slice(0,n);return chain},async toArray(){return structuredClone(result)}};return chain},
  async countDocuments(filter={}){return rows.filter(row=>matches(row,filter)).length},
  aggregate(){return {async toArray(){const counts={};for(const row of rows)counts[row.status]=(counts[row.status]||0)+1;return Object.entries(counts).map(([_id,count])=>({_id,count}))}}},
  async insertOne(row){rows.push(structuredClone(row));return {insertedId:row.id}},
  async findOne(filter){return structuredClone(rows.find(row=>matches(row,filter))||null)},
  async updateOne(filter,update){const row=rows.find(row=>matches(row,filter));if(!row)return {matchedCount:0,modifiedCount:0};Object.assign(row,update.$set||{});return {matchedCount:1,modifiedCount:1}},
  async deleteOne(filter){const index=rows.findIndex(row=>matches(row,filter));if(index<0)return {deletedCount:0};rows.splice(index,1);return {deletedCount:1}}
 };
 const database={collection:()=>collection};
 const app=express();app.use(express.json());
 registerGrowthRoutes(app,{db:async()=>database,adminAuth:(req,_res,next)=>{req.admin={email:"owner@example.com"};next()},randomUUID,now:()=>new Date("2026-12-09T00:00:00.000Z").toISOString()});
 const server=app.listen(0),url=new Promise(resolve=>server.once("listening",()=>resolve("http://127.0.0.1:"+server.address().port)));
 return {rows,server,url};
}
const post=(url,payload)=>fetch(url+"/api/admin/growth/prospects",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
const valid={businessName:"Ada Fashion",category:"Fashion",state:"Lagos",source:"Instagram",publicUrl:"https://instagram.com/adafashion",contactMethod:"WhatsApp",contactValue:"08012345678",followUpConsent:false,notes:"Sells clothing through DMs."};

test("growth centre saves a prospect without assuming follow-up permission",async()=>{
 const h=createHarness();try{const response=await post(await h.url,valid),data=await response.json();assert.equal(response.status,201);assert.equal(data.prospect.status,"discovered");assert.equal(data.prospect.followUpConsent,false);assert.equal(h.rows.length,1)}finally{h.server.close()}
});

test("growth centre rejects invalid Nigerian states and non-HTTPS business links",async()=>{
 const h=createHarness();try{let response=await post(await h.url,{...valid,state:"Atlantis"});assert.equal(response.status,400);response=await post(await h.url,{...valid,publicUrl:"http://example.com"});assert.equal(response.status,400);assert.equal(h.rows.length,0)}finally{h.server.close()}
});

test("growth centre records who and when follow-up permission was granted",async()=>{
 const h=createHarness();try{const created=await post(await h.url,valid);const {prospect}=await created.json();const response=await fetch((await h.url)+"/api/admin/growth/prospects/"+prospect.id,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({followUpConsent:true})});const data=await response.json();assert.equal(response.status,200);assert.equal(data.prospect.followUpConsent,true);assert.equal(data.prospect.followUpConsentBy,"owner@example.com");assert.ok(data.prospect.followUpConsentAt)}finally{h.server.close()}
});

test("growth centre revokes follow-up permission and deletes prospects",async()=>{
 const h=createHarness();try{const created=await post(await h.url,valid);const {prospect}=await created.json();let response=await fetch((await h.url)+"/api/admin/growth/prospects/"+prospect.id,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({followUpConsent:false,status:"interested"})});assert.equal(response.status,200);assert.equal((await response.json()).prospect.followUpConsent,false);response=await fetch((await h.url)+"/api/admin/growth/prospects/"+prospect.id,{method:"DELETE"});assert.equal(response.status,200);assert.equal(h.rows.length,0)}finally{h.server.close()}
});
