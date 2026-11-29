export const writingStates={writing:'В процессе написания',finished:'Завершено',paused:'На паузе',frozen:'Заморожено'};
const text=(value,max)=>String(value||'').trim().slice(0,max);
export function publicationDetails(value={}){
  return {
    language:/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value.language||'')?value.language:'ru',
    status:Object.hasOwn(writingStates,value.status)?value.status:'writing',
    edition:text(value.edition,120),comment:text(value.comment,1200),
    reviews:value.reviews==='closed'?'closed':'open'
  };
}
