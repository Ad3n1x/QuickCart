import {fmt} from "./format.js";
import {normalizePhone} from "./phone.js";

const cleanLine=(value,maxLength=140)=>String(value??"")
  .normalize("NFKC")
  .replace(/[\u0000-\u001f\u007f\r\n\t]+/g," ")
  .replace(/\s+/g," ")
  .trim()
  .slice(0,maxLength);

export function buildSellerOrderHandoffHref(order){
  const phone=normalizePhone(order?.sellerHandoffPhone).replace(/\D/g,"");
  const orderId=cleanLine(order?.orderId||order?.id,96);
  if(!phone||!orderId)return "";

  const storeName=cleanLine(order?.storeName||order?.store?.storeName||"the seller",120);
  const lines=[
    `Hello ${storeName}, I placed an order through QuickCart.`,
    `Order reference: ${orderId}`
  ];
  const items=Array.isArray(order?.items)?order.items:[];
  if(items.length){
    lines.push("Items:");
    for(const item of items.slice(0,15)){
      const quantity=Number(item?.quantity);
      const safeQuantity=Number.isSafeInteger(quantity)&&quantity>0?quantity:1;
      lines.push(`• ${safeQuantity} × ${cleanLine(item?.name||"Item",120)}`);
    }
    if(items.length>15)lines.push(`• ${items.length-15} more item${items.length-15===1?"":"s"}`);
  }
  const total=Number(order?.total);
  if(Number.isFinite(total))lines.push(`Order total: ${fmt(total)}`);
  const fulfillment=String(order?.fulfillment||"pickup").toLowerCase()==="delivery"?"Delivery":"Pickup";
  lines.push(`Fulfilment: ${fulfillment}`);
  lines.push("Please review the full order and buyer details in your QuickCart seller dashboard.");

  return `https://wa.me/${phone}?text=${encodeURIComponent(lines.join("\n"))}`;
}
