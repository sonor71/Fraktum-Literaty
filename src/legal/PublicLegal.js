import {premiumEnabled} from '../runtime-flags.js';
import {esc} from '../ui.js';
import {legalFooter,legalPages} from './routes.js';

function mailLink(email){
  return `<a href="mailto:${encodeURIComponent(email).replace('%40','@')}">${esc(email)}</a>`;
}

function requisites(merchant){
  if(!merchant)return '<p>Реквизиты получателя платежей пока не опубликованы.</p>';
  const fields=[
    ['Получатель платежей',esc(merchant.name)],['Статус','Самозанятый, плательщик НПД'],
    ['ИНН',esc(merchant.inn)],['Электронная почта',mailLink(merchant.email)],
    ['Телефон',`<a href="tel:${esc(merchant.phone)}">${esc(merchant.phone)}</a>`]
  ];
  return `<dl class="legal-requisites">${fields.map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}

export function renderPublicLegal(root,key,publication={}){
  const title=legalPages[key];
  const document=publication.documents?.[key];
  let content;
  if(key==='requisites')content=requisites(publication.merchant);
  else if(key==='support'){
    content=`<p><a href="/#/assistance">Открыть обращения в личном кабинете</a></p>
      ${publication.merchant?.supportByEmail?`<p>Электронная почта поддержки и обращений по оплате ${mailLink(publication.merchant.email)}</p>`:''}`;
  }else if(key==='subscription-terms'&&!premiumEnabled){
    content='<p>Подключение подписки временно закрыто.</p>';
  }else if(document){
    content=`<p class="muted">Редакция ${esc(document.version)}</p><div class="legal-text">${esc(document.text)}</div>`;
  }else content='<p>Утверждённая редакция документа пока не опубликована.</p>';
  root.innerHTML=`<div class="legal-layout"><header class="legal-header"><a href="/">Фрактум Библиотека</a></header>
    <main class="card legal-page"><h1>${title}</h1>${content}</main>${legalFooter(key)}</div>`;
}
