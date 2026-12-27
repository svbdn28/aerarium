// Aerarium: письма банков → приложение.
// Скрипт живёт в отдельной почте, куда приходят только письма банков. Раз в 5 минут он находит новые письма
// от ČS, ČSOB и UniCredit, в которых есть сумма, и передаёт их текст в приложение. Больше ничего не читает и не меняет.
// Адрес ниже — личный и только на приём: прочитать по нему ничего нельзя. Никому его не показывай.
const INBOX = '{{INBOX}}';
const BANKS = ['csas.cz', 'csob.cz', 'unicreditgroup.cz', 'unicreditbank.cz', 'unicredit.eu'];

// Запусти один раз: включает проверку каждые 5 минут и сразу передаёт то, что уже пришло
function start() {
  stop();
  PropertiesService.getScriptProperties().deleteAllProperties();
  send('hello' + Date.now(), { s: 'hello', x: '', f: '', at: new Date().toISOString(), ok: true });
  check();
  ScriptApp.newTrigger('check').timeBased().everyMinutes(5).create();
}

// Выключить: запусти, если автоимпорт больше не нужен
function stop() { ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t)); }

function check() {
  const P = PropertiesService.getScriptProperties(), now = Date.now(), last = Number(P.getProperty('last')) || now - 30 * 864e5;
  const done = JSON.parse(P.getProperty('done') || '[]'), had = new Set(done);
  // час внахлёст, чтобы ничего не потерять на границе; повторы отсекает done
  const found = GmailApp.search(`from:(${BANKS.join(' OR ')}) after:${Math.floor(last / 1000) - 3600}`, 0, 100);
  for (const m of found.flatMap(t => t.getMessages()).sort((a, b) => a.getDate() - b.getDate())) {
    const id = m.getId(); if (had.has(id) || m.getDate().getTime() < last - 2 * 864e5) continue;
    const f = (m.getFrom().match(/[^<>\s]+@[^<>\s]+/) || [''])[0].toLowerCase(), bank = BANKS.find(b => f.endsWith('@' + b) || f.endsWith('.' + b)); if (!bank) continue;
    const x = text(m.getBody());
    if (/\d\s?(Kč|[A-Z]{3}\b)/.test(x)) send(id, { s: m.getSubject().slice(0, 200), x, f, at: m.getDate().toISOString(), ok: signed(m.getRawContent(), bank) });
    had.add(id); done.push(id); P.setProperty('done', JSON.stringify(done.slice(-300)));
  }
  P.setProperty('last', String(now));
}

// Письмо правда от банка: Gmail сам проверил его подпись. Свой ответ он пишет самым верхним
function signed(raw, bank) {
  const h = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' '), a = (h.match(/^Authentication-Results: *mx\.google\.com;.*$/mi) || [''])[0];
  return new RegExp('dkim=pass[^;]*header\\.i=@([\\w-]+\\.)*' + bank.replace(/\./g, '\\.') + '\\b', 'i').test(a);
}

function text(html) {
  return html.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(p|div|tr|td|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|\u00a0/g, ' ').replace(/[\u200b-\u200f\u034f\u00ad\ufeff]/g, '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, 3000);
}

function send(id, o) {
  const fields = {}; for (const k in o) fields[k] = typeof o[k] === 'boolean' ? { booleanValue: o[k] } : { stringValue: o[k] };
  const r = UrlFetchApp.fetch(INBOX + id, { method: 'post', contentType: 'application/json', payload: JSON.stringify({ fields }), muteHttpExceptions: true }), c = r.getResponseCode();
  if (c === 409) return; // такое письмо уже передано
  if (c === 403) throw new Error('Приложение не принимает письма: возьми в нём новый код. Если автоимпорт больше не нужен, запусти stop.');
  if (c !== 200) throw new Error('Письмо не передалось, ответ ' + c + '. Попробую ещё раз через 5 минут.');
}
