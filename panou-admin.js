// Owner-facing admin panel: view every order across all customers, change
// status. Mirrors cont.js's auth-gating pattern (onAuthStateChanged toggling
// hidden views), but the actual "is this user allowed to see this" check is
// enforced by Firestore security rules (firestore.rules), not by this page -
// this client-side admins/{uid} check is only for UX, never trusted as security.
(function () {
  if (!window.firebase || !firebase.auth) return;

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  const auth = firebase.auth();
  const db = firebase.firestore();

  const loggedOutView = document.getElementById('adminLoggedOut');
  const noAccessView = document.getElementById('adminNoAccess');
  const panelView = document.getElementById('adminPanel');
  const logoutBtn = document.getElementById('adminLogoutBtn');

  const loginForm = document.getElementById('adminLoginForm');
  const loginError = document.getElementById('adminLoginError');

  const ordersList = document.getElementById('adminOrdersList');
  const ordersEmpty = document.getElementById('adminOrdersEmpty');
  const returnsList = document.getElementById('adminReturnsList');
  const returnsEmpty = document.getElementById('adminReturnsEmpty');

  const STATUS_LABELS = { noua: 'În așteptare confirmare', confirmata: 'Confirmată', livrata: 'Livrată', anulata: 'Anulată' };
  const RETURN_STATUS_LABELS = { noua: 'Nouă', rezolvata: 'Rezolvată' };

  function friendlyError(code) {
    const map = {
      'auth/user-not-found': 'E-mail sau parolă incorectă.',
      'auth/wrong-password': 'E-mail sau parolă incorectă.',
      'auth/invalid-credential': 'E-mail sau parolă incorectă.',
      'auth/too-many-requests': 'Prea multe încercări. Încearcă din nou mai târziu.',
    };
    return map[code] || 'A apărut o eroare. Te rugăm încearcă din nou.';
  }

  loginForm?.addEventListener('submit', function (e) {
    e.preventDefault();
    loginError.hidden = true;
    const email = document.getElementById('adminEmail').value.trim();
    const password = document.getElementById('adminPassword').value;
    auth.signInWithEmailAndPassword(email, password).catch(function (err) {
      loginError.textContent = friendlyError(err.code);
      loginError.hidden = false;
    });
  });

  logoutBtn?.addEventListener('click', function () { auth.signOut(); });

  // Sidebar section switching
  const sidebarLinks = document.querySelectorAll('.admin-sidebar-link');
  const sections = document.querySelectorAll('.admin-panel-section');
  sidebarLinks.forEach(function (link) {
    link.addEventListener('click', function () {
      sidebarLinks.forEach(function (l) { l.classList.remove('is-active'); });
      sections.forEach(function (s) { s.classList.remove('is-active'); });
      link.classList.add('is-active');
      document.getElementById('section-' + link.dataset.section)?.classList.add('is-active');
      if (link.dataset.section === 'products') loadProducts();
    });
  });

  function setBadge(id, count) {
    const el = document.getElementById(id);
    if (!el) return;
    if (count > 0) { el.textContent = String(count); el.hidden = false; }
    else { el.hidden = true; }
  }

  // createdAt is normally a Firestore Timestamp, but a doc written by hand or
  // by a script can hold a string/number instead. One bad doc used to throw
  // here and blank the whole orders list, so accept all three.
  function toJsDate(value) {
    return typeof value.toDate === 'function' ? value.toDate() : new Date(value);
  }

  // Orders as last rendered, so the quantity editor can read an order's
  // items without another Firestore read.
  const ordersById = {};

  function renderOrders(docs) {
    setBadge('badgeOrders', docs.filter(function (d) { return (d.data().status || 'noua') === 'noua'; }).length);
    if (!docs.length) {
      ordersEmpty.hidden = false;
      ordersList.innerHTML = '';
      return;
    }
    ordersEmpty.hidden = true;
    ordersList.innerHTML = docs.map(function (doc) {
      const o = doc.data();
      const uid = doc.ref.parent.parent.id;
      ordersById[doc.id] = { uid: uid, order: o };
      const date = o.createdAt ? toJsDate(o.createdAt).toLocaleString('ro-RO') : '';
      const status = o.status || 'noua';
      const numberLabel = o.orderNumber ? '#' + String(o.orderNumber).padStart(4, '0') : doc.id;
      const items = (o.items || []).map(function (i) {
        return '<li>' + (i.qty || 1) + '× ' + escapeHtml(i.name) + ' — ' + (i.price || 0).toFixed(2).replace('.', ',') + ' Lei</li>';
      }).join('');
      const s = o.shipping || {};
      const shipping = [s.name, s.address, s.city, s.county, s.postalCode, s.country].filter(Boolean).map(escapeHtml).join(', ');

      let awbLine;
      if (o.awbNumber) {
        awbLine = '<span class="admin-order-awb is-ok">AWB: ' + escapeHtml(String(o.awbNumber)) + '</span>'
          + '<button type="button" class="btn-text admin-order-awb-label" data-awb="' + escapeHtml(String(o.awbNumber)) + '">Tipărește eticheta</button>';
      } else if (o.awbError) {
        awbLine = '<span class="admin-order-awb is-error">AWB: eroare la generare</span>'
          + '<button type="button" class="btn-text admin-order-awb-retry" data-uid="' + uid + '" data-order-id="' + doc.id + '">Reîncearcă AWB</button>';
      } else if (o.paymentMethod === 'card' && o.paymentStatus !== 'paid') {
        awbLine = '<span class="admin-order-awb">AWB: se generează după plată</span>';
      } else {
        awbLine = '<span class="admin-order-awb">AWB: în curs de generare</span>'
          + '<button type="button" class="btn-text admin-order-awb-retry" data-uid="' + uid + '" data-order-id="' + doc.id + '">Generează AWB</button>';
      }

      return '<div class="admin-order" data-uid="' + uid + '" data-order-id="' + doc.id + '">'
        + '<div class="admin-order-top">'
        + '<strong>' + numberLabel + '</strong>'
        + '<span>' + (o.total || 0).toFixed(2).replace('.', ',') + ' Lei</span>'
        + '<span>' + date + '</span>'
        + '<select class="admin-order-status" data-order-id="' + doc.id + '" data-uid="' + uid + '" data-current="' + status + '" data-confirm-email-sent="' + (o.confirmedEmailSentAt ? 'true' : 'false') + '">'
        + Object.keys(STATUS_LABELS).map(function (key) {
          return '<option value="' + key + '"' + (key === status ? ' selected' : '') + '>' + STATUS_LABELS[key] + '</option>';
        }).join('')
        + '</select>'
        + '</div>'
        + '<div class="admin-order-customer">' + escapeHtml(o.customerName || '') + ' &middot; ' + escapeHtml(o.customerEmail || '') + '</div>'
        + '<div class="admin-order-shipping">' + shipping + '</div>'
        + '<div class="admin-order-payment">' + paymentLabel(o) + '</div>'
        + '<div class="admin-order-awb-line">' + awbLine + '</div>'
        + '<ul class="admin-order-items">' + items + '</ul>'
        + orderEditLine(doc.id, o, status)
        + '</div>';
    }).join('');
  }

  function paymentLabel(o) {
    if (o.paymentMethod !== 'card') return 'Plată: ramburs (la livrare)';
    if (o.paymentStatus === 'paid') return '<span class="is-ok">Plată: card, achitată</span>';
    if (o.paymentStatus === 'failed') return '<span class="is-error">Plată: card, eșuată</span>';
    return 'Plată: card, în așteptare';
  }

  const UPDATE_STATUS_ENDPOINT = 'https://boutique-kastel-api.vercel.app/api/update-order-status';

  // --- Reduce quantities when the shop is short on stock ------------------
  // The server (vercel-api/lib/order-edit.js) recalculates the total, swaps
  // the FAN AWB for one with the new ramburs amount, and emails the customer.
  function lei(n) { return Number(n || 0).toFixed(2).replace('.', ',') + ' Lei'; }

  function orderEditLine(orderId, o, status) {
    const notes = [];
    if (o.itemsEditedAt) {
      notes.push('<span class="admin-order-edited">Cantități modificate din panou · total inițial ' + lei(o.originalTotal) + '</span>');
    }
    if (o.refundDue > 0) {
      notes.push('<span class="admin-order-refund">De returnat clientului: ' + lei(o.refundDue) + ' (din contul NETOPIA)</span>');
    }
    const editable = status !== 'anulata' && status !== 'livrata';
    if (!notes.length && !editable) return '';
    return '<div class="admin-order-edit-line">' + notes.join('')
      + (editable ? '<button type="button" class="btn-text admin-order-edit-items" data-order-id="' + orderId + '">Modifică cantitățile</button>' : '')
      + '</div>';
  }

  function openItemsEditor(orderEl, orderId) {
    const entry = ordersById[orderId];
    if (!entry) return;
    const list = orderEl.querySelector('.admin-order-items');
    const line = orderEl.querySelector('.admin-order-edit-line');
    const items = entry.order.items || [];
    const editor = document.createElement('div');
    editor.className = 'admin-items-editor';
    editor.innerHTML = '<p class="admin-items-editor-hint">Scade cantitatea la cât ai în stoc (0 = scoate produsul). Clientul primește un email cu modificarea, iar AWB-ul se refă automat cu suma nouă.</p>'
      + items.map(function (i) {
        return '<label class="admin-items-editor-row">'
          + '<span>' + escapeHtml(i.name) + '</span>'
          + '<input type="number" min="0" max="' + i.qty + '" value="' + i.qty + '" data-cod="' + escapeHtml(String(i.cod)) + '" data-price="' + (i.price || 0) + '">'
          + '<small>din ' + i.qty + '</small>'
          + '</label>';
      }).join('')
      + '<p class="admin-items-editor-preview"></p>'
      + '<div class="admin-items-editor-actions">'
      + '<button type="button" class="btn btn-cart admin-items-save">Salvează și anunță clientul</button>'
      + '<button type="button" class="btn-text admin-items-cancel">Renunță</button>'
      + '</div>';
    list.hidden = true;
    if (line) line.hidden = true;
    list.after(editor);

    const inputs = editor.querySelectorAll('input');
    const preview = editor.querySelector('.admin-items-editor-preview');
    function clampAndPreview() {
      let subtotal = 0;
      inputs.forEach(function (input) {
        const max = Number(input.max);
        const v = Math.min(max, Math.max(0, parseInt(input.value, 10) || 0));
        if (String(v) !== input.value) input.value = v;
        subtotal += v * Number(input.dataset.price);
      });
      preview.textContent = 'Produse după modificare: ' + lei(subtotal) + ' (înainte: ' + lei(entry.order.subtotal) + '). Transportul nu crește.';
    }
    inputs.forEach(function (input) { input.addEventListener('input', clampAndPreview); });
    clampAndPreview();

    editor.querySelector('.admin-items-cancel').addEventListener('click', function () {
      editor.remove();
      list.hidden = false;
      if (line) line.hidden = false;
    });

    editor.querySelector('.admin-items-save').addEventListener('click', function () {
      const newQty = {};
      let changed = false;
      let remaining = 0;
      inputs.forEach(function (input) {
        const item = items.find(function (i) { return String(i.cod) === input.dataset.cod; });
        const v = parseInt(input.value, 10) || 0;
        newQty[input.dataset.cod] = v;
        remaining += v;
        if (item && v !== item.qty) changed = true;
      });
      if (!changed) { alert('Nu ai schimbat nicio cantitate.'); return; }
      if (!remaining) { alert('Nu poți scoate toate produsele. Pentru asta pune comanda pe „Anulată”.'); return; }
      if (!confirm('Salvezi modificarea? Clientul primește un email, iar dacă există AWB, cel vechi se anulează și se generează unul nou (va trebui să tipărești eticheta nouă).')) return;

      const btn = this;
      btn.disabled = true;
      btn.textContent = 'Se salvează...';
      auth.currentUser.getIdToken().then(function (idToken) {
        return fetch(UPDATE_STATUS_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
          body: JSON.stringify({ uid: entry.uid, orderId: orderId, items: newQty }),
        });
      }).then(function (res) { return res.json(); })
        .then(function (result) {
          if (!result.updated) throw new Error(result.error || 'edit-failed');
          const msgs = ['Comanda a fost modificată. Total nou: ' + lei(result.total) + ' (înainte ' + lei(result.previousTotal) + ').'];
          if (result.awbCreated === true) msgs.push('AWB nou: ' + result.awbNumber + '. Tipărește eticheta nouă, cea veche nu mai e valabilă.');
          if (result.awbCreated === false) msgs.push('AWB-ul vechi a fost anulat, dar cel nou nu s-a putut genera. Apasă „Reîncearcă AWB”.');
          if (result.refundDue > 0) msgs.push('Comanda era plătită cu cardul: returnează clientului ' + lei(result.refundDue) + ' din contul NETOPIA.');
          if (!result.emailSent) msgs.push('Atenție: emailul către client nu a putut fi trimis.');
          alert(msgs.join('\n\n'));
          loadAllOrders();
        })
        .catch(function (err) {
          alert(err && err.message && err.message !== 'edit-failed' ? err.message : 'Nu am putut modifica comanda. Încearcă din nou.');
          btn.disabled = false;
          btn.textContent = 'Salvează și anunță clientul';
        });
    });
  }

  ordersList?.addEventListener('click', function (e) {
    const btn = e.target.closest('.admin-order-edit-items');
    if (!btn) return;
    openItemsEditor(btn.closest('.admin-order'), btn.dataset.orderId);
  });

  ordersList?.addEventListener('change', function (e) {
    const select = e.target.closest('.admin-order-status');
    if (!select) return;
    const uid = select.dataset.uid;
    const orderId = select.dataset.orderId;
    select.disabled = true;

    // Cancelling goes through the server (not a direct Firestore write) so
    // it also cancels any already-created FAN Courier AWB and emails the
    // owner's own inbox as a record - see vercel-api/api/update-order-status.js.
    if (select.value === 'anulata') {
      auth.currentUser.getIdToken().then(function (idToken) {
        return fetch(UPDATE_STATUS_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
          body: JSON.stringify({ uid: uid, orderId: orderId, status: 'anulata' }),
        });
      }).then(function (res) { return res.json(); })
        .then(function (result) {
          if (!result.canceled) alert('Nu am putut anula comanda. Încearcă din nou.');
          loadAllOrders();
        })
        .catch(function () { alert('Nu am putut anula comanda. Încearcă din nou.'); })
        .finally(function () { select.disabled = false; });
      return;
    }

    // Other statuses also go through the server: "confirmata" emails the
    // customer once (see vercel-api/api/update-order-status.js).
    const newStatus = select.value;
    if (newStatus === 'confirmata' && select.dataset.confirmEmailSent !== 'true'
        && !confirm('Clientul va primi un email că a fost confirmată comanda (cu AWB-ul și linkul de urmărire). Continui?')) {
      select.value = select.dataset.current;
      select.disabled = false;
      return;
    }
    auth.currentUser.getIdToken().then(function (idToken) {
      return fetch(UPDATE_STATUS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
        body: JSON.stringify({ uid: uid, orderId: orderId, status: newStatus }),
      });
    }).then(function (res) { return res.json(); })
      .then(function (result) {
        if (!result.updated) throw new Error(result.error || 'update-failed');
        if (newStatus === 'confirmata' && !result.emailSent && result.emailReason !== 'already-sent') {
          alert('Statusul a fost salvat, dar emailul către client nu a putut fi trimis.');
        }
        loadAllOrders();
      })
      .catch(function () {
        alert('Nu am putut actualiza statusul. Încearcă din nou.');
        select.value = select.dataset.current;
        select.disabled = false;
      });
  });

  const RETRY_AWB_ENDPOINT = 'https://boutique-kastel-api.vercel.app/api/retry-order-awb';
  const LABEL_ENDPOINT = 'https://boutique-kastel-api.vercel.app/api/get-awb-label';

  ordersList?.addEventListener('click', function (e) {
    const labelBtn = e.target.closest('.admin-order-awb-label');
    if (!labelBtn) return;
    const awb = labelBtn.dataset.awb;
    labelBtn.disabled = true;
    labelBtn.textContent = 'Se încarcă...';

    auth.currentUser.getIdToken().then(function (idToken) {
      return fetch(LABEL_ENDPOINT + '?awb=' + encodeURIComponent(awb), {
        headers: { Authorization: 'Bearer ' + idToken },
      });
    }).then(function (res) {
      if (!res.ok) throw new Error('label-failed');
      return res.blob();
    }).then(function (blob) {
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    }).catch(function () {
      alert('Nu am putut genera eticheta. Încearcă din nou.');
    }).finally(function () {
      labelBtn.disabled = false;
      labelBtn.textContent = 'Tipărește eticheta';
    });
  });

  ordersList?.addEventListener('click', function (e) {
    const btn = e.target.closest('.admin-order-awb-retry');
    if (!btn) return;
    const uid = btn.dataset.uid;
    const orderId = btn.dataset.orderId;
    btn.disabled = true;
    btn.textContent = 'Se generează...';

    auth.currentUser.getIdToken().then(function (idToken) {
      return fetch(RETRY_AWB_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
        body: JSON.stringify({ uid: uid, orderId: orderId }),
      });
    }).then(function (res) { return res.json(); })
      .then(function (result) {
        if (!result.created && result.reason !== 'already-has-awb') {
          alert('Nu am putut genera AWB-ul. Verifică adresa comenzii sau încearcă din nou.');
        }
        loadAllOrders();
      })
      .catch(function () {
        alert('Nu am putut genera AWB-ul. Încearcă din nou.');
        btn.disabled = false;
        btn.textContent = 'Reîncearcă AWB';
      });
  });

  function loadAllOrders() {
    db.collectionGroup('orders').orderBy('createdAt', 'desc').get()
      .then(function (snap) { renderOrders(snap.docs); })
      .catch(function (err) {
        console.error('Nu am putut încărca comenzile:', err);
        ordersEmpty.hidden = false;
        ordersEmpty.textContent = 'Nu am putut încărca comenzile.';
      });
  }

  function renderReturns(docs) {
    setBadge('badgeReturns', docs.filter(function (d) { return (d.data().status || 'noua') === 'noua'; }).length);
    if (!docs.length) {
      returnsEmpty.hidden = false;
      returnsList.innerHTML = '';
      return;
    }
    returnsEmpty.hidden = true;
    returnsList.innerHTML = docs.map(function (doc) {
      const r = doc.data();
      const date = r.createdAt ? toJsDate(r.createdAt).toLocaleString('ro-RO') : '';
      const status = r.status || 'noua';
      const numberLabel = r.orderNumber ? '#' + String(r.orderNumber).padStart(4, '0') : r.orderId;

      return '<div class="admin-order" data-return-id="' + doc.id + '">'
        + '<div class="admin-order-top">'
        + '<strong>Comanda ' + numberLabel + '</strong>'
        + '<span>' + escapeHtml(r.reason || '') + '</span>'
        + '<span>' + date + '</span>'
        + '<select class="admin-return-status" data-return-id="' + doc.id + '">'
        + Object.keys(RETURN_STATUS_LABELS).map(function (key) {
          return '<option value="' + key + '"' + (key === status ? ' selected' : '') + '>' + RETURN_STATUS_LABELS[key] + '</option>';
        }).join('')
        + '</select>'
        + '</div>'
        + '<div class="admin-order-customer">' + escapeHtml(r.customerName || '') + ' &middot; ' + escapeHtml(r.customerEmail || '') + '</div>'
        + (r.message ? '<div class="admin-order-shipping">' + escapeHtml(r.message) + '</div>' : '')
        + '</div>';
    }).join('');
  }

  returnsList?.addEventListener('change', function (e) {
    const select = e.target.closest('.admin-return-status');
    if (!select) return;
    select.disabled = true;
    db.collection('returnRequests').doc(select.dataset.returnId)
      .update({ status: select.value })
      .catch(function () {
        alert('Nu am putut actualiza statusul. Încearcă din nou.');
      })
      .finally(function () { select.disabled = false; });
  });

  function loadAllReturns() {
    db.collection('returnRequests').orderBy('createdAt', 'desc').get()
      .then(function (snap) { renderReturns(snap.docs); })
      .catch(function (err) {
        console.error('Nu am putut încărca cererile de retur:', err);
        returnsEmpty.hidden = false;
        returnsEmpty.textContent = 'Nu am putut încărca cererile de retur.';
      });
  }

  // ---------- Products section ----------
  const CATEGORY_LABELS = {
    PRF: 'Parfumuri', 'PRF-niche': 'Parfumuri niche',
    ICP: 'Îngrijire corporală', ALC: 'Băuturi', DLC: 'Dulciuri', CAF: 'Cafea',
  };
  function categoryKey(p) { return p.category === 'PRF' && p.niche ? 'PRF-niche' : p.category; }

  const productsGrid = document.getElementById('adminProductsGrid');
  const productsEmpty = document.getElementById('adminProductsEmpty');
  const productsLoading = document.getElementById('adminProductsLoading');
  const productsCount = document.getElementById('adminProductCount');
  const productSearch = document.getElementById('adminProductSearch');
  const productCategory = document.getElementById('adminProductCategory');
  const productOutOnly = document.getElementById('adminProductOutOnly');

  let ALL_PRODUCTS = [];
  let productsLoaded = false;
  const pendingStockSaves = {};

  function formatPriceAdmin(p) {
    return p != null ? p.toFixed(2).replace('.', ',') + ' Lei' : '';
  }

  function renderProductCard(p) {
    const isOut = (p.stock || 0) <= 0;
    const isInactive = p.active === false;
    return '<div class="admin-product-card' + (isInactive ? ' is-inactive' : '') + '" data-cod="' + p.cod + '">'
      + '<div class="admin-product-img">'
      + (p.bottle_image ? '<img src="' + p.bottle_image + '" alt="' + escapeHtml(p.name) + '" loading="lazy">' : '<span class="admin-product-noimg">Fără poză</span>')
      + (isOut ? '<span class="stock-badge out">Stoc epuizat</span>' : '')
      + (isInactive ? '<span class="admin-product-offbadge">Scos din vânzare</span>' : '')
      + '</div>'
      + '<div class="admin-product-info">'
      + '<span class="product-brand">' + escapeHtml(p.brand || '') + '</span>'
      + '<h3>' + escapeHtml(p.name) + '</h3>'
      + '<span class="product-price">' + formatPriceAdmin(p.price) + '</span>'
      + '<label class="admin-product-stock-label">Stoc'
      + '<input type="number" min="0" step="1" class="admin-product-stock-input" data-cod="' + p.cod + '" value="' + (p.stock != null ? p.stock : 0) + '">'
      + '</label>'
      + '<label class="admin-product-photo-btn">Schimbă poza'
      + '<input type="file" accept="image/*" class="admin-product-photo-input" data-cod="' + p.cod + '" hidden>'
      + '</label>'
      + '<button type="button" class="admin-product-toggle" data-cod="' + p.cod + '" data-active="' + (isInactive ? 'false' : 'true') + '">'
      + (isInactive ? 'Repune în vânzare' : 'Scoate din vânzare')
      + '</button>'
      + '<button type="button" class="admin-product-edit-btn" data-cod="' + p.cod + '">Editează produsul</button>'
      + '<span class="admin-product-saved" data-cod-saved="' + p.cod + '" hidden>Salvat ✓</span>'
      + '</div>'
      + '</div>';
  }

  // Resize/compress to keep uploads fast and under the server's size limit -
  // a raw phone photo can be 5-10MB, far more than needed for a product shot.
  function compressImageFile(file, maxDim) {
    maxDim = maxDim || 1200;
    return new Promise(function (resolve, reject) {
      const img = new Image();
      const reader = new FileReader();
      reader.onload = function () {
        img.onload = function () {
          let w = img.width, h = img.height;
          if (w > h && w > maxDim) { h = Math.round(h * maxDim / w); w = maxDim; }
          else if (h > maxDim) { w = Math.round(w * maxDim / h); h = maxDim; }
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  const UPLOAD_ENDPOINT = 'https://boutique-kastel-api.vercel.app/api/upload-product-image';
  const RESTYLE_ENDPOINT = 'https://boutique-kastel-api.vercel.app/api/restyle-product-image';
  const aiRestyleToggle = document.getElementById('adminAiRestyle');

  function uploadProductImage(cod, dataUrl) {
    return auth.currentUser.getIdToken().then(function (idToken) {
      return fetch(UPLOAD_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
        body: JSON.stringify({ cod: cod, imageDataUrl: dataUrl }),
      });
    }).then(function (res) {
      if (!res.ok) return res.json().then(function (j) { throw new Error(j.error || 'upload-failed'); });
      return res.json();
    }).then(function (data) { return data.url; });
  }

  function restyleProductImage(cod, dataUrl) {
    return auth.currentUser.getIdToken().then(function (idToken) {
      return fetch(RESTYLE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
        body: JSON.stringify({ cod: cod, imageDataUrl: dataUrl }),
      });
    }).then(function (res) {
      if (!res.ok) return res.json().then(function (j) { throw new Error(j.error || 'restyle-failed'); });
      return res.json();
    });
  }

  // Fades a modal overlay in/out via the .is-open class (see style.css)
  // instead of snapping the `hidden` attribute on/off, so opening and
  // closing any admin modal feels smooth rather than an instant jump cut.
  function openModal(overlay) {
    overlay.hidden = false;
    requestAnimationFrame(function () { overlay.classList.add('is-open'); });
  }
  function closeModal(overlay) {
    overlay.classList.remove('is-open');
    setTimeout(function () { overlay.hidden = true; }, 220);
  }

  // Shows the AI result next to the original and lets the owner pick one,
  // rather than silently trusting the AI restyle - resolves with the chosen URL.
  // Closing without picking (✕, backdrop click, Escape) keeps the original
  // photo rather than leaving the flow stuck with no way out.
  const pickerOverlay = document.getElementById('adminPhotoPickerOverlay');
  const pickerOriginalImg = document.getElementById('pickerOriginalImg');
  const pickerRestyledImg = document.getElementById('pickerRestyledImg');
  const pickerOriginalBtn = document.getElementById('pickerOriginalBtn');
  const pickerRestyledBtn = document.getElementById('pickerRestyledBtn');
  const pickerCloseBtn = document.getElementById('pickerCloseBtn');

  function pickPhoto(originalUrl, restyledUrl) {
    return new Promise(function (resolve) {
      pickerOriginalImg.src = originalUrl;
      pickerRestyledImg.src = restyledUrl;
      openModal(pickerOverlay);
      function cleanup(choice) {
        closeModal(pickerOverlay);
        pickerOriginalBtn.removeEventListener('click', onOriginal);
        pickerRestyledBtn.removeEventListener('click', onRestyled);
        pickerCloseBtn.removeEventListener('click', onCancel);
        pickerOverlay.removeEventListener('click', onBackdrop);
        document.removeEventListener('keydown', onKeydown);
        resolve(choice);
      }
      function onOriginal() { cleanup(originalUrl); }
      function onRestyled() { cleanup(restyledUrl); }
      function onCancel() { cleanup(originalUrl); }
      function onBackdrop(e) { if (e.target === pickerOverlay) cleanup(originalUrl); }
      function onKeydown(e) { if (e.key === 'Escape') cleanup(originalUrl); }
      pickerOriginalBtn.addEventListener('click', onOriginal);
      pickerRestyledBtn.addEventListener('click', onRestyled);
      pickerCloseBtn.addEventListener('click', onCancel);
      pickerOverlay.addEventListener('click', onBackdrop);
      document.addEventListener('keydown', onKeydown);
    });
  }

  // Either restyles with AI (owner then picks original vs AI result) or does
  // a plain upload, depending on the "Restilizează cu AI" toggle. Resolves
  // with the final Cloudinary URL to save.
  function processProductImage(cod, dataUrl) {
    if (aiRestyleToggle && aiRestyleToggle.checked) {
      return restyleProductImage(cod, dataUrl).then(function (result) {
        return pickPhoto(result.originalUrl, result.restyledUrl);
      }, function () {
        // AI restyle is optional - if Gemini is down or out of credit, fall
        // back to a plain upload so the owner is never blocked from changing
        // a photo.
        return uploadProductImage(cod, dataUrl);
      });
    }
    return uploadProductImage(cod, dataUrl);
  }

  productsGrid?.addEventListener('change', function (e) {
    const fileInput = e.target.closest('.admin-product-photo-input');
    if (!fileInput || !fileInput.files[0]) return;
    const cod = fileInput.dataset.cod;
    const card = productsGrid.querySelector('.admin-product-card[data-cod="' + cod + '"]');
    const label = fileInput.closest('.admin-product-photo-btn');
    const originalText = label.firstChild.textContent;
    label.firstChild.textContent = 'Se procesează...';
    fileInput.disabled = true;

    compressImageFile(fileInput.files[0])
      .then(function (dataUrl) { return processProductImage(cod, dataUrl); })
      .then(function (url) {
        return db.collection('products').doc(cod).set({ image: url, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true }).then(function () { return url; });
      })
      .then(function (url) {
        const p = ALL_PRODUCTS.find(function (x) { return x.cod === cod; });
        if (p) p.bottle_image = url;
        const imgWrap = card?.querySelector('.admin-product-img');
        if (imgWrap) {
          const existingImg = imgWrap.querySelector('img');
          if (existingImg) existingImg.src = url;
          else imgWrap.insertAdjacentHTML('afterbegin', '<img src="' + url + '" alt="">');
          imgWrap.querySelector('.admin-product-noimg')?.remove();
        }
      })
      .catch(function () {
        alert('Nu am putut încărca poza. Încearcă din nou.');
      })
      .finally(function () {
        label.firstChild.textContent = originalText;
        fileInput.disabled = false;
        fileInput.value = '';
      });
  });

  // ---------- Add new product ----------
  const addProductBtn = document.getElementById('adminAddProductBtn');
  const modalOverlay = document.getElementById('adminProductModalOverlay');
  const modalClose = document.getElementById('adminProductModalClose');
  const productForm = document.getElementById('adminProductForm');
  const productFormError = document.getElementById('adminProductFormError');
  const apImageInput = document.getElementById('apImage');
  const apImagePreview = document.getElementById('apImagePreview');
  const apDescriptionInput = document.getElementById('apDescription');
  const apGenerateDescBtn = document.getElementById('apGenerateDescBtn');
  const DESCRIPTION_ENDPOINT = 'https://boutique-kastel-api.vercel.app/api/generate-product-description';

  apGenerateDescBtn?.addEventListener('click', function () {
    const name = document.getElementById('apName').value.trim();
    const brand = document.getElementById('apBrand').value.trim();
    const category = document.getElementById('apCategory').value;
    if (!name) {
      productFormError.textContent = 'Completează numele produsului înainte de a genera descrierea.';
      productFormError.hidden = false;
      return;
    }
    productFormError.hidden = true;
    apGenerateDescBtn.disabled = true;
    apGenerateDescBtn.textContent = 'Se generează...';

    auth.currentUser.getIdToken().then(function (idToken) {
      return fetch(DESCRIPTION_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
        body: JSON.stringify({ name: name, brand: brand, category: category === 'PRF-niche' ? 'PRF' : category }),
      });
    }).then(function (res) {
      if (!res.ok) return res.json().then(function (j) { throw new Error(j.error || 'generate-failed'); });
      return res.json();
    }).then(function (data) {
      apDescriptionInput.value = data.description;
    }).catch(function () {
      productFormError.textContent = 'Nu am putut genera descrierea. Încearcă din nou.';
      productFormError.hidden = false;
    }).finally(function () {
      apGenerateDescBtn.disabled = false;
      apGenerateDescBtn.textContent = 'Generează cu AI';
    });
  });

  // Editing an existing product reuses the same "Produs nou" modal instead
  // of a separate UI: pre-fill it from the product, lock the cod (it's the
  // Firestore doc id, can't change after creation), and branch the submit
  // handler to update() instead of overwriting isNew:true on a real catalog
  // item. null = add-new mode; a product object = editing that product.
  let editingProduct = null;
  const apCodInput = document.getElementById('apCod');
  const modalTitle = document.getElementById('adminProductModalTitle');
  const submitBtn = document.getElementById('adminProductFormSubmit');

  function openProductModal() {
    editingProduct = null;
    productForm.reset();
    productFormError.hidden = true;
    apImagePreview.hidden = true;
    apCodInput.disabled = false;
    modalTitle.textContent = 'Produs nou';
    submitBtn.textContent = 'Salvează produsul';
    openModal(modalOverlay);
  }

  function openEditProductModal(p) {
    editingProduct = p;
    productForm.reset();
    productFormError.hidden = true;
    document.getElementById('apCod').value = p.cod;
    apCodInput.disabled = true; // doc id, not editable after creation
    document.getElementById('apName').value = p.name || '';
    document.getElementById('apBrand').value = p.brand || '';
    document.getElementById('apCategory').value = categoryKey(p) || 'PRF';
    document.getElementById('apPrice').value = p.price != null ? p.price : '';
    document.getElementById('apStock').value = p.stock != null ? p.stock : 0;
    apDescriptionInput.value = p.description || '';
    if (p.bottle_image) { apImagePreview.src = p.bottle_image; apImagePreview.hidden = false; }
    else { apImagePreview.hidden = true; }
    modalTitle.textContent = 'Editează produsul';
    submitBtn.textContent = 'Salvează modificările';
    openModal(modalOverlay);
  }

  function closeProductModal() { closeModal(modalOverlay); editingProduct = null; }

  addProductBtn?.addEventListener('click', openProductModal);
  productsGrid?.addEventListener('click', function (e) {
    const btn = e.target.closest('.admin-product-edit-btn');
    if (!btn) return;
    const p = ALL_PRODUCTS.find(function (x) { return x.cod === btn.dataset.cod; });
    if (p) openEditProductModal(p);
  });
  modalClose?.addEventListener('click', closeProductModal);
  modalOverlay?.addEventListener('click', function (e) { if (e.target === modalOverlay) closeProductModal(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modalOverlay.hidden) closeProductModal();
  });

  apImageInput?.addEventListener('change', function () {
    const file = apImageInput.files[0];
    if (!file) { apImagePreview.hidden = true; return; }
    const reader = new FileReader();
    reader.onload = function () { apImagePreview.src = reader.result; apImagePreview.hidden = false; };
    reader.readAsDataURL(file);
  });

  productForm?.addEventListener('submit', function (e) {
    e.preventDefault();
    productFormError.hidden = true;

    const cod = document.getElementById('apCod').value.trim();
    const name = document.getElementById('apName').value.trim();
    const brand = document.getElementById('apBrand').value.trim();
    const categoryRaw = document.getElementById('apCategory').value;
    const price = parseFloat(document.getElementById('apPrice').value);
    const stock = parseInt(document.getElementById('apStock').value, 10);
    const file = apImageInput.files[0];

    if (!cod || !name || isNaN(price) || isNaN(stock)) {
      productFormError.textContent = 'Completează toate câmpurile obligatorii.';
      productFormError.hidden = false;
      return;
    }
    if (!editingProduct && ALL_PRODUCTS.some(function (p) { return p.cod === cod; })) {
      productFormError.textContent = 'Există deja un produs cu acest cod.';
      productFormError.hidden = false;
      return;
    }

    const niche = categoryRaw === 'PRF-niche';
    const category = niche ? 'PRF' : categoryRaw;
    const isEdit = !!editingProduct;
    const submitBtn = document.getElementById('adminProductFormSubmit');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Se salvează...';

    const imageStep = file ? compressImageFile(file).then(function (dataUrl) { return processProductImage(cod, dataUrl); }) : Promise.resolve(null);

    imageStep.then(function (imageUrl) {
      const data = {
        name: name,
        brand: brand,
        category: category,
        category_label: CATEGORY_LABELS[categoryRaw] || '',
        niche: niche,
        price: price,
        stock: stock,
        description: apDescriptionInput.value.trim(),
      };
      // Only touch the stored photo if a new file was actually picked -
      // otherwise an edit with no photo change would blank out the existing one.
      if (imageUrl) data.image = imageUrl;
      if (!isEdit) {
        data.isNew = true; // flags it as admin-added (product-overrides.js
        data.active = true; // merges it into the catalog even though it has no catalog.json entry
      }
      data.updatedAt = firebase.firestore.FieldValue.serverTimestamp(); // see product-overrides.js
      return db.collection('products').doc(cod).set(data, { merge: true });
    }).then(function () {
      closeProductModal();
      productsLoaded = false; // force a refetch so the change shows up
      loadProducts();
    }).catch(function () {
      productFormError.textContent = 'Nu am putut salva produsul. Încearcă din nou.';
      productFormError.hidden = false;
    }).finally(function () {
      submitBtn.disabled = false;
      submitBtn.textContent = isEdit ? 'Salvează modificările' : 'Salvează produsul';
    });
  });

  function applyProductFilters() {
    const q = (productSearch?.value || '').trim();
    const cat = productCategory?.value || '';
    const outOnly = !!productOutOnly?.checked;

    const filtered = ALL_PRODUCTS.filter(function (p) {
      if (cat && categoryKey(p) !== cat) return false;
      if (outOnly && (p.stock || 0) > 0) return false;
      if (q && !fuzzyMatch(q, p.name) && !fuzzyMatch(q, p.brand || '')) return false;
      return true;
    });

    productsCount.textContent = filtered.length + (filtered.length === 1 ? ' produs' : ' produse');

    if (!filtered.length) {
      productsEmpty.hidden = false;
      productsGrid.innerHTML = '';
      return;
    }
    productsEmpty.hidden = true;
    productsGrid.innerHTML = filtered.map(renderProductCard).join('');
  }

  function loadProducts() {
    if (productsLoaded) { applyProductFilters(); return; }
    productsLoading.hidden = false;
    Promise.all([
      fetch('catalog.json').then(function (r) { return r.json(); }),
      db.collection('products').get(),
    ]).then(function (results) {
      const catalog = results[0];
      const overridesSnap = results[1];
      const overrides = {};
      overridesSnap.forEach(function (doc) { overrides[doc.id] = doc.data(); });

      // Mirrors product-overrides.js's merge exactly (stock/active/image/
      // description/name/brand/price overrides on existing catalog items),
      // plus appending brand-new admin-added products that have no
      // catalog.json entry at all. Missing that second part was the bug:
      // a product added from "+ Produs nou" saved fine to Firestore (and
      // showed on the live site, via product-overrides.js) but never
      // appeared back in this grid, because ALL_PRODUCTS was built by
      // mapping over catalog alone.
      const known = new Set(catalog.map(function (p) { return p.cod; }));
      ALL_PRODUCTS = catalog.map(function (p) {
        const o = overrides[p.cod];
        if (!o) return p;
        return Object.assign({}, p, {
          stock: typeof o.stock === 'number' ? o.stock : p.stock,
          active: o.active !== false,
          bottle_image: o.image || p.bottle_image,
          description: o.description || p.description,
          name: o.name || p.name,
          brand: o.brand || p.brand,
          price: typeof o.price === 'number' ? o.price : p.price,
        });
      });
      Object.keys(overrides).forEach(function (cod) {
        if (known.has(cod)) return;
        const o = overrides[cod];
        if (!o.isNew || !o.name) return;
        ALL_PRODUCTS.push({
          cod: cod,
          name: o.name,
          brand: o.brand || '',
          category: o.category || '',
          category_label: o.category_label || '',
          niche: !!o.niche,
          price: typeof o.price === 'number' ? o.price : null,
          stock: typeof o.stock === 'number' ? o.stock : 0,
          bottle_image: o.image || '',
          description: o.description || '',
          active: o.active !== false,
        });
      });
      productsLoaded = true;
      productsLoading.hidden = true;
      applyProductFilters();
    }).catch(function () {
      productsLoading.textContent = 'Nu am putut încărca produsele.';
    });
  }

  function saveStock(cod, value) {
    const card = productsGrid.querySelector('.admin-product-card[data-cod="' + cod + '"]');
    const savedEl = productsGrid.querySelector('[data-cod-saved="' + cod + '"]');
    db.collection('products').doc(cod).set({ stock: value, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true })
      .then(function () {
        const p = ALL_PRODUCTS.find(function (x) { return x.cod === cod; });
        if (p) p.stock = value;
        const badge = card?.querySelector('.stock-badge.out');
        if (value <= 0 && !badge && card) {
          card.querySelector('.admin-product-img').insertAdjacentHTML('afterbegin', '<span class="stock-badge out">Stoc epuizat</span>');
        } else if (value > 0 && badge) {
          badge.remove();
        }
        if (savedEl) {
          savedEl.hidden = false;
          setTimeout(function () { savedEl.hidden = true; }, 1500);
        }
      })
      .catch(function () {
        alert('Nu am putut salva stocul. Încearcă din nou.');
      });
  }

  productsGrid?.addEventListener('change', function (e) {
    const input = e.target.closest('.admin-product-stock-input');
    if (!input) return;
    const cod = input.dataset.cod;
    const value = Math.max(0, parseInt(input.value, 10) || 0);
    input.value = value;
    clearTimeout(pendingStockSaves[cod]);
    pendingStockSaves[cod] = setTimeout(function () { saveStock(cod, value); }, 400);
  });

  productsGrid?.addEventListener('click', function (e) {
    const btn = e.target.closest('.admin-product-toggle');
    if (!btn) return;
    const cod = btn.dataset.cod;
    const willBeActive = btn.dataset.active === 'false';
    btn.disabled = true;
    db.collection('products').doc(cod).set({ active: willBeActive, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true })
      .then(function () {
        const p = ALL_PRODUCTS.find(function (x) { return x.cod === cod; });
        if (p) p.active = willBeActive;
        applyProductFilters();
      })
      .catch(function () {
        alert('Nu am putut actualiza produsul. Încearcă din nou.');
      })
      .finally(function () { btn.disabled = false; });
  });

  productSearch?.addEventListener('input', applyProductFilters);
  productCategory?.addEventListener('change', applyProductFilters);
  productOutOnly?.addEventListener('change', applyProductFilters);

  auth.onAuthStateChanged(function (user) {
    loginForm.reset();
    loginError.hidden = true;

    if (!user) {
      loggedOutView.hidden = false;
      noAccessView.hidden = true;
      panelView.hidden = true;
      logoutBtn.hidden = true;
      return;
    }

    logoutBtn.hidden = false;
    db.collection('admins').doc(user.uid).get().then(function (doc) {
      if (!doc.exists) {
        loggedOutView.hidden = true;
        noAccessView.hidden = false;
        panelView.hidden = true;
        return;
      }
      loggedOutView.hidden = true;
      noAccessView.hidden = true;
      panelView.hidden = false;
      loadAllOrders();
      loadAllReturns();
    }).catch(function () {
      // Firestore rules deny read (not an admin), or a network error - either
      // way, fail closed rather than showing the panel.
      loggedOutView.hidden = true;
      noAccessView.hidden = false;
      panelView.hidden = true;
    });
  });
})();
