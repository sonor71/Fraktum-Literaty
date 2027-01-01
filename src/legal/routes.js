import {premiumEnabled} from '../runtime-flags.js';

export const legalDocuments={
  offer:'Публичная оферта',
  privacy:'Политика конфиденциальности',
  terms:'Пользовательское соглашение',
  'subscription-terms':'Условия подписки'
};

export const legalPages={requisites:'Реквизиты',...legalDocuments,support:'Поддержка'};

export function legalRoute(pathname){
  const key=pathname.replace(/^\/|\/$/g,'');
  return Object.hasOwn(legalPages,key)?key:null;
}

export function legalFooter(active){
  return `<footer class="legal-footer"><nav aria-label="Документы и поддержка">${Object.entries(legalPages)
    .filter(([key])=>key!=='subscription-terms'||premiumEnabled)
    .map(([key,title])=>`<a href="/${key}"${active===key?' aria-current="page"':''}>${title}</a>`).join('')}</nav></footer>`;
}
