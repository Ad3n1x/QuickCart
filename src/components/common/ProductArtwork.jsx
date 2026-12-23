import React from "react";
import {BookOpen,Camera,CarFront,Coffee,Footprints,House,Laptop,Package,Shirt,ShoppingBag,Smartphone,Sparkles} from "lucide-react";
import "../../styles/product-artwork.css";

const valueOf=value=>String(value||"").toLowerCase();

const paletteFor=(category,name)=>{
  const categoryValue=valueOf(category),nameValue=valueOf(name);
  if(/car|vehicle|auto|motorcycle|bike|scooter/.test(nameValue))return {background:"#dbe5e8",light:"#f3f7f7",accent:"#446a73",shadow:"#adc3c8"};
  if(/cloth|fashion|apparel|wear|textile/.test(categoryValue))return {background:"#eadbd0",light:"#f8eee6",accent:"#8a5b45",shadow:"#cfaa94"};
  if(/home|house|decor|ceramic|kitchen|living/.test(categoryValue))return {background:"#e4e1d3",light:"#f5f1e4",accent:"#6b7654",shadow:"#c3c5a8"};
  if(/beauty|care|skin|scent|candle|wellness/.test(categoryValue))return {background:"#ebd9d2",light:"#fbefeb",accent:"#a2645c",shadow:"#d9aaa0"};
  if(/food|drink|coffee|tea|grocery/.test(categoryValue))return {background:"#e7ddc6",light:"#f9f0dc",accent:"#92734c",shadow:"#d3bc8f"};
  if(/accessor|bag|jewel|travel/.test(categoryValue))return {background:"#d8e4dc",light:"#eff5ed",accent:"#3c7158",shadow:"#a8c3b1"};
  if(/phone|mobile|computer|laptop|tablet|electronic/.test(nameValue))return {background:"#dce2e7",light:"#f1f4f6",accent:"#4f6473",shadow:"#b1bec8"};
  if(/book|novel|journal|notebook|stationery/.test(nameValue))return {background:"#e9e1d0",light:"#f8f3e8",accent:"#8a6e48",shadow:"#cfbb98"};
  return {background:"#dce5df",light:"#f0f4ef",accent:"#3d7055",shadow:"#b3c8b9"};
};

const iconFor=(category,name)=>{
  const categoryValue=valueOf(category),nameValue=valueOf(name);
  if(/cloth|fashion|apparel|wear|textile/.test(categoryValue))return Shirt;
  if(/home|house|decor|ceramic|kitchen|living/.test(categoryValue))return House;
  if(/beauty|care|skin|scent|candle|wellness/.test(categoryValue))return Sparkles;
  if(/food|drink|coffee|tea|grocery/.test(categoryValue))return Coffee;
  if(/accessor|bag|jewel|travel/.test(categoryValue))return ShoppingBag;
  if(/car|vehicle|auto|motorcycle|bike|scooter/.test(nameValue))return CarFront;
  if(/phone|mobile/.test(nameValue))return Smartphone;
  if(/laptop|computer|tablet/.test(nameValue))return Laptop;
  if(/book|novel|journal|notebook/.test(nameValue))return BookOpen;
  if(/camera|photograph/.test(nameValue))return Camera;
  if(/shoe|sneaker|footwear/.test(nameValue))return Footprints;
  return Package;
};

export default function ProductArtwork({product,className=""}){
  const category=String(product?.category||product?.categoryName||product?.type||"Local find").trim()||"Local find";
  const Icon=iconFor(category,product?.name),palette=paletteFor(category,product?.name);
  return <div className={`product-artwork ${className}`.trim()} style={{"--art-bg":palette.background,"--art-light":palette.light,"--art-accent":palette.accent,"--art-shadow":palette.shadow}} aria-hidden="true">
    <span className="product-artwork-orbit product-artwork-orbit-one"/>
    <span className="product-artwork-orbit product-artwork-orbit-two"/>
    <span className="product-artwork-surface"><Icon size={54} strokeWidth={1.25}/></span>
  </div>;
}
