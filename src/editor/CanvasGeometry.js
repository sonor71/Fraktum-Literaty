import {PAGE_WIDTH,PAGE_HEIGHT} from './MediaModel.js';

const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));

export function groupDelta(members,dx,dy){
  const minX=Math.min(...members.map(member=>member.x));
  const minY=Math.min(...members.map(member=>member.y));
  const maxX=Math.max(...members.map(member=>member.x+member.w));
  const maxY=Math.max(...members.map(member=>member.y+member.h));
  return {x:clamp(dx,-minX,PAGE_WIDTH-maxX),y:clamp(dy,-minY,PAGE_HEIGHT-maxY)};
}

export function alignedPosition(members,target,alignment){
  const xMin=Math.min(...members.map(member=>member.x));
  const yMin=Math.min(...members.map(member=>member.y));
  const xMax=Math.max(...members.map(member=>member.x+member.w));
  const yMax=Math.max(...members.map(member=>member.y+member.h));
  if(alignment==='left')return {x:xMin,y:target.y};
  if(alignment==='right')return {x:xMax-target.w,y:target.y};
  if(alignment==='center')return {x:(xMin+xMax-target.w)/2,y:target.y};
  if(alignment==='top')return {x:target.x,y:yMin};
  if(alignment==='bottom')return {x:target.x,y:yMax-target.h};
  return {x:target.x,y:(yMin+yMax-target.h)/2};
}
