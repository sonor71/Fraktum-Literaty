const lists=new Set(['bulletList','orderedList']);

/**
 * Partition only at boundaries the schema permits. Table rows linked by a
 * rowspan travel together. Nested lists keep their enclosing list/item
 * structure and ordered lists continue with their original item numbers.
 */
export function splitBlock(node,position,view){
  if(node.type.name==='table')return splitTable(node,position,view);
  if(lists.has(node.type.name))return splitList(node,position,view);
  return [];
}

function childBlocks(node,position,view){
  const result=[];
  node.forEach((child,offset,index)=>{
    const from=position+1+offset;
    const rect=view.nodeDOM(from)?.getBoundingClientRect?.();
    if(rect)result.push({node:child,index,from,to:from+child.nodeSize,top:rect.top,bottom:rect.bottom});
  });
  return result;
}

function enclosing(node,parts,attrs=node.attrs){
  const fragment=node.type.createChecked(attrs,parts.map(part=>part.node),node.marks);
  return {
    node:fragment,from:parts[0].from,to:parts.at(-1).to,top:parts[0].top,
    bottom:parts.at(-1).bottom,parts
  };
}

function splitTable(table,position,view){
  const rows=childBlocks(table,position,view);
  if(rows.length!==table.childCount||!rows.length)return [];
  const result=[];
  for(let start=0;start<rows.length;){
    let end=start+1;
    for(let index=start;index<end;index++){
      rows[index].node.forEach(cell=>{end=Math.min(rows.length,Math.max(end,index+(Number(cell.attrs.rowspan)||1)));});
    }
    result.push(enclosing(table,rows.slice(start,end)));
    start=end;
  }
  return result;
}

function splitList(list,position,view){
  const items=childBlocks(list,position,view);
  if(items.length!==list.childCount||!items.length)return [];
  const result=[];
  for(const item of items){
    const attrs=list.type.name==='orderedList'?{...list.attrs,start:(list.attrs.start||1)+item.index}:list.attrs;
    const children=childBlocks(item.node,item.from,view);
    const canSplit=children.length===item.node.childCount&&children.some(child=>lists.has(child.node.type.name));
    if(!canSplit){result.push({...enclosing(list,[item],attrs),itemIndex:item.index});continue;}

    const groups=[];
    for(const [index,child] of children.entries()){
      const nested=splitBlock(child.node,child.from,view);
      if(nested.length<2){
        if(!groups.length)groups.push([]);
        groups.at(-1).push(child);
        continue;
      }
      if(!groups.length)groups.push([]);
      groups.at(-1).push(nested[0]);
      for(const part of nested.slice(1))groups.push([part]);
      if(index===children.length-1)break;
    }
    for(const [index,parts] of groups.entries()){
      const placeholder=item.node.type.schema.nodes.paragraph.create();
      const contents=index?[{node:placeholder},...parts]:parts;
      const inner={
        ...enclosing(item.node,contents),from:parts[0].from,to:parts.at(-1).to,top:parts[0].top,
        parts:contents
      };
      result.push({...enclosing(list,[inner],attrs),itemIndex:item.index,continuation:index>0});
    }
  }
  return result;
}

function mergeParts(left,right){
  if(!left||!right)return null;
  if(left.node.type!==right.node.type)return null;
  const type=left.node.type.name;
  if(!left.parts||!right.parts)return null;
  if(type==='orderedList'&&right.itemIndex!==left.itemIndex+left.parts.length&&!right.continuation)return null;
  const parts=[...left.parts];
  if(lists.has(type)&&right.continuation){
    const item=parts.pop();
    const continuation=right.parts[0];
    const merged=[...item.parts];
    const remaining=continuation.parts.slice(1);
    const nested=mergeParts(merged.at(-1),remaining[0]);
    if(nested){merged.pop();remaining.shift();merged.push(nested);}
    merged.push(...remaining);
    parts.push(enclosing(item.node,merged),...right.parts.slice(1));
  }else parts.push(...right.parts);
  return {...enclosing(left.node,parts),itemIndex:left.itemIndex,continuation:left.continuation};
}

export function mergeBlockSlices(left,right){
  return mergeParts(left,right);
}

export function mapBlockPosition(part,position,localStart){
  if(!part.parts)return localStart+Math.max(0,Math.min(part.node.nodeSize,position-part.from));
  let offset=localStart+1;
  for(const child of part.parts){
    if(child.from!==undefined&&position<=child.to)return mapBlockPosition(child,position,offset);
    offset+=child.node.nodeSize;
  }
  return offset-1;
}
