import {esc} from '../ui.js';
import {admin,button,clubEmpty,date,roles,valueOptions} from './CommunityView.js';

const close=()=>button('close-editor','Закрыть');

export function floodPassForm(rows){
  return `<section class="club-form"><h2>Приглашения во флуд</h2>
    <form data-club-form="flood-pass" data-secret="${[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,'0')).join('')}">
      <label>Срок действия, часов <input name="hours" type="number" min="1" max="168" value="24" required></label>
      <label>Количество использований <input name="uses" type="number" min="1" max="100" value="1" required></label>
      <button type="submit">Выдать код</button>
    </form>
    ${rows.map(row=>`<div class="club-actions"><span>${row.uses} из ${row.max_uses} · до ${esc(date(row.expires_at))}</span>
      ${row.revoked_at?'Отозвано':button('revoke-pass','Отозвать',`data-id="${esc(row.id)}"`)}</div>`).join('')}
    ${close()}</section>`;
}
export function redeemFloodForm(){
  return `<form class="club-form" data-club-form="redeem-flood"><h2>Вступить во флуд</h2>
    <label>Код приглашения<input name="secret" pattern="[a-fA-F0-9]{64}" required maxlength="64" autocomplete="off"></label>
    <button type="submit" class="primary">Вступить</button>${close()}</form>`;
}

export function voiceView(club,channels,available){
  return `<div class="club-section-head"><h2>Голосовые каналы</h2>
    ${admin(club)&&club.can_write?button('new-voice','Новый голосовой канал'):''}</div>
    ${!available?clubEmpty('Сервис звонков для этой установки ещё не подключён.'):''}
    <div class="club-stack">${channels.map(row=>`<article class="club-entry"><small>${esc(row.category)}</small>
      <h3>${esc(row.title)}</h3><span>${row.archived_at?'В архиве':`Занято мест ${row.participants} из 10`}</span>
      <div class="club-actions">${available&&!row.archived_at?button('join-voice','Подключиться',`data-id="${esc(row.id)}"`,'primary'):''}
      ${admin(club)&&club.can_write?button('edit-voice','Настроить',`data-id="${esc(row.id)}"`):''}</div></article>`).join('')||clubEmpty('Доступных голосовых каналов пока нет.')}</div>`;
}

export function voiceForm(channel){
  return `<form class="club-form" data-club-form="voice" data-id="${esc(channel?.id||crypto.randomUUID())}" data-new="${!channel}">
    <h2>${channel?'Настройки голосового канала':'Новый голосовой канал'}</h2>
    <label>Название<input name="title" value="${esc(channel?.title)}" minlength="2" maxlength="100" required></label>
    <label>Категория<input name="category" value="${esc(channel?.category)}" maxlength="80"></label>
    <label>Порядок<input name="position" type="number" value="${channel?.position??0}"></label>
    <fieldset><legend>Кто может подключиться</legend>${Object.entries(roles).map(([id,label])=>
      `<label><input type="checkbox" name="read_roles" value="${id}" ${!channel||channel.read_roles.includes(id)?'checked':''} ${id==='owner'?'disabled':''}> ${label}</label>`).join('')}</fieldset>
    ${channel?`<label><input type="checkbox" name="archived" ${channel.archived_at?'checked':''}> Архивировать</label>`:''}
    <button type="submit" class="primary">Сохранить</button>${close()}</form>`;
}

export function noticeForm(mode,channel=''){
  return `<form class="club-form" data-club-form="notices" data-id="${esc(channel)}">
    <h2>${channel?'Уведомления канала':'Уведомления объединения'}</h2>
    <label>Доставка<select name="mode">${valueOptions({all:'Все новые сообщения и публикации',mentions:'Только упоминания',none:'Выключено'},mode)}</select></label>
    <button type="submit" class="primary">Сохранить</button>${close()}</form>`;
}
