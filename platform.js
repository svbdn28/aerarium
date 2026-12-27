// Замена платформы артефакта Claude: тот же window.claude.use(name), но поверх Firebase.
// Обычный скрипт, а не модуль: window.claude должен существовать до того, как основной скрипт вызовет start().
// Firebase подгружается динамическим import(), а use('db') отдаёт базу только после входа.
(() => {
  const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';
  // Запись считается сделанной, когда она легла в локальный кэш: без сети подтверждения сервера можно ждать долго
  const ACK_WAIT = 2500, GET_WAIT = 2500;

  const fb = Promise.all([
    import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js'), import(SDK + 'firebase-firestore.js'), import('./firebase-config.js'),
  ]).then(([A, Au, F, C]) => {
    const app = A.initializeApp(C.firebaseConfig), auth = Au.getAuth(app);
    // undefined в данных старая база молча отбрасывала, как JSON; Firestore без этой опции бросает ошибку
    const fs = F.initializeFirestore(app, { ignoreUndefinedProperties: true, localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
    return { Au, F, auth, fs };
  });

  // Первый вошедший пользователь. До входа use('db') просто ждёт, а приложение показывает экран входа
  let state, leaving = false; // undefined — ещё неизвестно, null — никто не вошёл
  const watchers = [], user = fb.then(({ Au, auth }) => new Promise(ok => Au.onAuthStateChanged(auth, u => {
    // Сессия закончилась, пока страница открыта: перезагрузка, чтобы в памяти не осталось данных прежнего пользователя
    if (!u && state && !leaving) { location.reload(); return; }
    state = u; if (u) ok(u);
    for (const f of watchers) f(u);
  })));

  // Вход по ссылке на почту: письмо открывает эту же страницу с кодом в адресе
  const LINK_KEY = 'signin-email';
  const page = () => location.origin + location.pathname;
  const linkPending = fb.then(({ Au, auth }) => Au.isSignInWithEmailLink(auth, location.href));
  async function finishLink(email) {
    const { Au, auth } = await fb;
    await Au.signInWithEmailLink(auth, email, location.href);
    try { localStorage.removeItem(LINK_KEY); } catch {}
    history.replaceState(null, '', page());
  }
  const stored = () => { try { return localStorage.getItem(LINK_KEY); } catch { return null; } };
  // Почта запомнена при отправке письма — вход завершается сам; ссылку открыли на другом устройстве — почту спросит экран входа
  linkPending.then(p => { if (p && stored()) finishLink(stored()).catch(e => console.error(e)); });

  window.aerarium = {
    // f(user | null): сразу после выяснения, вошёл ли кто-то, и при каждом входе
    onAuth(f) { watchers.push(f); if (state !== undefined) f(state); },
    // true, если страницу открыли по ссылке из письма, но почту надо ввести ещё раз
    needEmail: () => linkPending.then(p => p && !stored()),
    async google() { const { Au, auth } = await fb; await Au.signInWithPopup(auth, new Au.GoogleAuthProvider()); },
    // Отправить письмо со ссылкой или, если страницу открыли по ссылке на другом устройстве, завершить вход
    async emailLink(email) {
      if (await linkPending) return finishLink(email);
      const { Au, auth } = await fb;
      await Au.sendSignInLinkToEmail(auth, email, { url: page(), handleCodeInApp: true });
      try { localStorage.setItem(LINK_KEY, email); } catch {}
    },
    // Выйти и стереть локальную копию базы: следующий на этом устройстве не увидит чужих данных
    async signOut() {
      const { Au, F, auth, fs } = await fb;
      leaving = true; await Au.signOut(auth);
      try { await F.terminate(fs); await F.clearIndexedDbPersistence(fs); } catch (e) { console.warn('Local cache not cleared', e); }
      location.reload();
    },
  };

  // Код приложения узнаёт переполнение базы по коду quota_exceeded
  const err = e => { throw e?.code === 'resource-exhausted' ? Object.assign(new Error(e.message), { code: 'quota_exceeded' }) : e; };
  const write = p => { p.catch(e => console.error('Firestore write failed', e)); return Promise.race([p, new Promise(r => setTimeout(r, navigator.onLine ? ACK_WAIT : 0))]).catch(err); };
  // Снимки в том виде, к которому привык код: exists — свойство, data() — метод
  const docSnap = s => ({ id: s.id, exists: s.exists(), data: () => s.data(), metadata: s.metadata });
  const qSnap = s => ({ docs: s.docs.map(docSnap), size: s.size, empty: s.empty, metadata: s.metadata });

  const db = Promise.all([fb, user]).then(([{ F, fs }, u]) => {
    const root = `users/${u.uid}/`;
    const docApi = r => ({
      id: r.id, ref: r,
      // Сервер молчит (плохая сеть или связь держит другая, уснувшая вкладка) — берём локальную копию: её всё время обновляет подписка
      get: () => { const g = F.getDoc(r); return Promise.race([g, new Promise(ok => setTimeout(ok, GET_WAIT)).then(() => F.getDocFromCache(r).catch(() => g))]).then(docSnap, err); },
      set: (data, o) => write(F.setDoc(r, data, o?.merge ? { merge: true } : {})),
      // Старая база сливала вложенные объекты: импорт CSV передаёт в tx только новые операции месяца.
      // updateDoc заменил бы поле tx целиком, поэтому здесь глубокое слияние
      update: data => write(F.setDoc(r, data, { merge: true })),
      delete: () => write(F.deleteDoc(r)),
      onSnapshot: (next, fail) => F.onSnapshot(r, { includeMetadataChanges: true }, s => next(docSnap(s)), fail),
    });
    const queryApi = q => ({
      limit: n => queryApi(F.query(q, F.limit(n))),
      get: () => F.getDocs(q).then(qSnap, err),
      onSnapshot: (next, fail) => F.onSnapshot(q, { includeMetadataChanges: true }, s => next(qSnap(s)), fail),
    });
    return {
      doc: path => docApi(F.doc(fs, root + path)),
      // Пачка записей одним запросом (до 500 операций): b.set(db.doc(path), data), потом b.commit()
      batch: () => { const b = F.writeBatch(fs); return { set: (d, data) => { b.set(d.ref, data); }, commit: () => write(b.commit()) }; },
      // Ящик автоимпорта: скрипт из почты (letters.gs) кладёт сюда письма банков, приложение разбирает их и удаляет. Доступ — в firestore.rules
      inbox: key => {
        const r = F.doc(fs, 'inbox/' + key), c = F.collection(r, 'mail'), { projectId, apiKey } = fs.app.options;
        return {
          url: `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/inbox/${key}/mail?key=${apiKey}&documentId=`,
          // Здесь нужен ответ самого сервера: без него неизвестно, примет ли база письма
          open: () => Promise.race([F.setDoc(r, { uid: u.uid }), new Promise((_, no) => setTimeout(no, 10000, new Error('No answer from the server')))]),
          close: async () => { for (const x of (await F.getDocs(c)).docs) await F.deleteDoc(x.ref); await F.deleteDoc(r); },
          onSnapshot: (next, fail) => F.onSnapshot(F.query(c, F.limit(300)), s => next(s.docs.map(x => ({ ...x.data(), id: x.id }))), fail),
          drop: id => write(F.deleteDoc(F.doc(c, id))),
        };
      },
      collection: name => { const c = F.collection(fs, root + name); return { ...queryApi(c), doc: id => docApi(id ? F.doc(c, id) : F.doc(c)) }; },
    };
  });

  const downloads = {
    async save({ filename, data, mimeType = 'text/csv;charset=utf-8' }) {
      const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type: mimeType })), a = document.createElement('a');
      a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  };

  // Офлайн-оболочка и установка как приложения (sw.js)
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(e => console.warn('No offline mode', e)));

  // sample (запросы к Claude) нет: приложение прячет камеру, а Ask переходит в режим копирования
  window.claude = { use: name => name === 'db' ? db : Promise.resolve(name === 'downloads' ? downloads : null) };
})();
