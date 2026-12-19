/* =====================================================================
   Faculty & Staff Directory - North South University
   Sign-in, role-based access, directory, reports and record management.
   Data is embedded in index.html (see build.py).
   ===================================================================== */
(function () {
  'use strict';

  // ---------- Constants ----------
  const FIELDS = ['faculty_id', 'full_name', 'designation', 'department_code',
                  'email', 'phone', 'person_type', 'employment_status'];
  const STATUSES = [
    { value: 'ACTIVE', label: 'Active', cls: 'active', bar: 'bar-green' },
    { value: 'ON_LEAVE', label: 'On leave', cls: 'on_leave', bar: 'bar-amber' },
    { value: 'INACTIVE', label: 'Inactive', cls: 'inactive', bar: 'bar-gray' },
    { value: 'RETIRED', label: 'Retired', cls: 'retired', bar: 'bar-slate' }
  ];
  const ROLE_HOME = { admin: 'dashboard', faculty: 'profile', staff: 'profile', student: 'student-info' };
  const SESSION_KEY = 'nsuRdsSession';
  const ID_RE = /^(FAC|STF)\d{3,5}$/;
  const EMAIL_RE = /^[\w.+-]+@[\w-]+\.[a-zA-Z]{2,}$/;
  const LIMITS = { name: 120, designation: 60, email: 160 };

  // Demo accounts. Passwords are stored only as salted SHA-256 hashes.
  // Replace with server-side authentication before any real use.
  const ACCOUNTS = [
    { username: 'admin', role: 'admin', linkedId: null, salt: 'nsu-rds|admin',
      hash: '530a668dd8534ed810d7eeb74c53e79792308dade2fa6a958c98dfeb2c29ea72' },
    { username: 'FAC001', role: 'faculty', linkedId: 'FAC001', salt: 'nsu-rds|FAC001',
      hash: '066388b74b9b99ff49de68f620ad72f9d1fec56bafafd646be2312df4a2b99f7' },
    { username: 'STF001', role: 'staff', linkedId: 'STF001', salt: 'nsu-rds|STF001',
      hash: '8291a3e5579981deab174c2d4a5c66b1a0011c0cd060516b8a3b2900c48351bd' },
    { username: '2610000042', role: 'student', linkedId: '2610000042', salt: 'nsu-rds|2610000042',
      hash: '0d7196ffd5729e6c8915184a5e63433550089b41eb337dacaf206772a73ca987' }
  ];

  // ---------- State ----------
  const state = {
    people: [],
    students: [],
    departments: [],
    user: null,
    dirty: false,
    sortKey: 'faculty_id',
    sortDir: 1
  };

  // ---------- DOM helpers ----------
  const $ = (id) => document.getElementById(id);
  const els = {
    loginForm: $('loginForm'), loginUser: $('loginUser'), loginPass: $('loginPass'), loginError: $('loginError'),
    logoutBtn: $('logoutBtn'), userName: $('userName'), userRole: $('userRole'),
    statTotal: $('statTotal'), statFaculty: $('statFaculty'), statStaff: $('statStaff'), statLeave: $('statLeave'),
    profileCard: $('profileCard'),
    directoryTitle: $('directoryTitle'), directoryDesc: $('directoryDesc'),
    search: $('searchBox'), deptFilter: $('deptFilter'), typeFilter: $('typeFilter'), statusFilter: $('statusFilter'),
    rows: $('rows'), empty: $('emptyState'), tableCount: $('tableCount'), unsaved: $('unsavedBanner'),
    exportBtn: $('exportBtn'), addBtn: $('addBtn'),
    addDialog: $('addDialog'), addForm: $('addForm'), formError: $('formError'),
    fDept: $('fDept'), fStatus: $('fStatus'),
    deptBars: $('deptBars'), statusBars: $('statusBars'), deptNote: $('deptNote'), statusNote: $('statusNote'),
    toasts: $('toasts'), navToggle: $('navToggle'), siteNav: $('siteNav')
  };

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(message, isError) {
    const t = document.createElement('div');
    t.className = 'toast' + (isError ? ' error' : '');
    t.textContent = message;
    els.toasts.appendChild(t);
    setTimeout(function () { t.remove(); }, 3500);
  }

  function currentRole() {
    return state.user ? state.user.role : null;
  }

  // ---------- Phone numbers (Bangladesh mobile) ----------
  // Accepts 01XXXXXXXXX or +8801XXXXXXXXX with optional spaces or dashes.
  // Returns the standard form "+880 1XXX-XXXXXX", or null if invalid.
  function normalizePhone(value) {
    const digits = String(value || '').replace(/\D/g, '');
    let local = null;
    if (digits.length === 13 && digits.indexOf('880') === 0) local = digits.slice(3);
    else if (digits.length === 11 && digits.indexOf('01') === 0) local = digits.slice(1);
    if (!local || !/^1[3-9]\d{8}$/.test(local)) return null;
    return '+880 ' + local.slice(0, 4) + '-' + local.slice(4);
  }

  // ---------- CSV ----------
  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else { inQuotes = false; }
        } else {
          field += c;
        }
      } else if (c === '"') {
        inQuotes = true;
      } else if (c === ',') {
        row.push(field); field = '';
      } else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row);
        row = []; field = '';
      } else {
        field += c;
      }
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (x) { return x.trim() !== ''; }); });
  }

  function csvToObjects(text) {
    const rows = parseCSV(text);
    if (rows.length === 0) return [];
    const headers = rows[0].map(function (h) { return h.trim(); });
    return rows.slice(1).map(function (r) {
      const obj = {};
      headers.forEach(function (h, i) { obj[h] = (r[i] || '').trim(); });
      return obj;
    });
  }

  function csvEscape(value) {
    const s = String(value == null ? '' : value);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(records) {
    const lines = [FIELDS.join(',')];
    records.forEach(function (r) {
      lines.push(FIELDS.map(function (f) { return csvEscape(r[f]); }).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }

  // ---------- Data loading (embedded in index.html) ----------
  function loadEmbedded() {
    state.people = csvToObjects(document.getElementById('faculty-data').textContent);
    state.departments = csvToObjects(document.getElementById('department-data').textContent);
    state.students = csvToObjects(document.getElementById('student-data').textContent);
    populateSelects();
  }

  function populateSelects() {
    const deptOptions = state.departments.map(function (d) {
      return '<option value="' + esc(d.department_code) + '">' +
             esc(d.department_code + ' - ' + d.department_name) + '</option>';
    }).join('');
    els.deptFilter.innerHTML = '<option value="">All departments</option>' + deptOptions;
    els.fDept.innerHTML = '<option value="">Select department</option>' + deptOptions;

    const statusOptions = STATUSES.map(function (s) {
      return '<option value="' + s.value + '">' + s.label + '</option>';
    }).join('');
    els.fStatus.innerHTML = statusOptions;
    els.statusFilter.innerHTML = '<option value="">All statuses</option>' + statusOptions;
  }

  // ---------- Authentication ----------
  async function sha256Hex(text) {
    if (!window.crypto || !window.crypto.subtle) throw new Error('no-crypto');
    const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  // Accepts a user ID (e.g. FAC001) or the email of a faculty/staff member.
  function findAccount(identifier) {
    const id = identifier.trim();
    const byName = ACCOUNTS.find(function (a) { return a.username.toLowerCase() === id.toLowerCase(); });
    if (byName) return byName;
    if (id.indexOf('@') !== -1) {
      const person = state.people.find(function (p) { return p.email.toLowerCase() === id.toLowerCase(); });
      if (person) return ACCOUNTS.find(function (a) { return a.linkedId === person.faculty_id; }) || null;
    }
    return null;
  }

  async function verifyPassword(account, password) {
    const hash = await sha256Hex(account.salt + ':' + password);
    return hash === account.hash;
  }

  function enterApp(account) {
    state.user = account;
    document.body.dataset.auth = 'in';
    document.body.dataset.role = account.role;
    const name = account.linkedId
      ? findRecordName(account.linkedId) || account.username
      : account.username === 'admin' ? 'Administrator' : 'Student';
    els.userName.textContent = name;
    els.userRole.textContent = { admin: 'Administrator', faculty: 'Faculty', staff: 'Staff', student: 'Student' }[account.role];
    applyRole(account.role);
    applyDirectoryView(account.role);
    renderAll();
    const home = ROLE_HOME[account.role];
    if (window.location.hash !== '#' + home) window.location.hash = home;
  }

  function signOut() {
    state.user = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
    document.body.dataset.auth = 'out';
    document.body.dataset.role = '';
    els.loginError.textContent = '';
    els.loginUser.value = '';
    els.loginPass.value = '';
    window.location.hash = '';
    window.scrollTo(0, 0);
  }

  function applyRole(role) {
    document.querySelectorAll('[data-roles]').forEach(function (el) {
      el.hidden = el.dataset.roles.split(' ').indexOf(role) === -1;
    });
  }

  function applyDirectoryView(role) {
    if (role === 'student') {
      els.directoryTitle.textContent = 'Faculty Directory';
      els.directoryDesc.textContent = 'Search for faculty members by name, ID, email or department.';
    } else {
      els.directoryTitle.textContent = 'Directory';
      els.directoryDesc.textContent = 'Search by ID, name, email or phone. Filters can be combined. Select a column heading to sort.';
    }
  }

  function findPerson(id) {
    return state.people.find(function (p) { return p.faculty_id === id; }) || null;
  }

  function findStudent(id) {
    return state.students.find(function (x) { return x.student_id === id; }) || null;
  }

  function findRecordName(id) {
    const p = findPerson(id) || findStudent(id);
    return p ? (p.full_name) : null;
  }

  // Student's own record card (students see only their own record)
  function renderStudentCard() {
    const card = document.getElementById('studentCard');
    if (!card) return;
    const acc = state.user;
    if (!acc || acc.role !== 'student') { card.innerHTML = ''; return; }
    const st = acc.linkedId ? findStudent(acc.linkedId) : null;
    if (!st) {
      card.innerHTML = '<p class="muted">No student record is linked to this account.</p>';
      return;
    }
    const dept = state.departments.find(function (d) { return d.department_code === st.department_code; });
    const item = function (label, value) {
      return '<div class="profile-item"><dt>' + label + '</dt><dd>' + (value ? esc(value) : '<span class="muted">-</span>') + '</dd></div>';
    };
    card.innerHTML =
      '<h3 class="panel-title">My student record</h3>' +
      '<dl class="profile-list">' +
        item('Full name', st.full_name) +
        item('Student ID', st.student_id) +
        item('Department', dept ? dept.department_name : st.department_code) +
        item('Program', st.program) +
        item('Batch', st.batch) +
        item('Email', st.email) +
        item('Mobile', st.phone) +
        '<div class="profile-item"><dt>Academic status</dt><dd>' + esc(st.academic_status.replace('_', ' ').toLowerCase().replace(/^./, function (c) { return c.toUpperCase(); })) + '</dd></div>' +
      '</dl>';
  }

  function restoreSession() {
    let username = null;
    try { username = sessionStorage.getItem(SESSION_KEY); } catch (e) { username = null; }
    if (!username) return;
    const account = ACCOUNTS.find(function (a) { return a.username === username; });
    if (account) enterApp(account);
  }

  function bindLogin() {
    els.loginForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      els.loginError.textContent = '';
      const identifier = els.loginUser.value.trim();
      const password = els.loginPass.value;
      if (!identifier || !password) {
        els.loginError.textContent = 'Enter your user ID and password.';
        return;
      }
      const account = findAccount(identifier);
      let ok = false;
      try {
        ok = !!account && await verifyPassword(account, password);
      } catch (err) {
        els.loginError.textContent = 'Sign-in is not supported in this browser. Try Chrome, Edge or Firefox.';
        return;
      }
      if (!ok) {
        els.loginError.textContent = 'User ID or password is incorrect.';
        els.loginPass.value = '';
        return;
      }
      try { sessionStorage.setItem(SESSION_KEY, account.username); } catch (err) { /* ignore */ }
      els.loginPass.value = '';
      enterApp(account);
    });
    els.logoutBtn.addEventListener('click', signOut);
  }

  // ---------- Filtering & sorting ----------
  function getFiltered() {
    if (currentRole() === 'student') return [];
    const text = els.search.value.trim().toLowerCase();
    const dept = els.deptFilter.value;
    const type = els.typeFilter.value;
    const status = els.statusFilter.value;
    const role = currentRole();
    const student = role === 'student';
    const ownOnly = role === 'faculty' || role === 'staff';

    const list = state.people.filter(function (p) {
      if (student && p.person_type !== 'FACULTY') return false;
      if (ownOnly && p.faculty_id !== state.user.linkedId) return false;
      const haystack = [p.faculty_id, p.full_name, p.email, p.phone].join(' ').toLowerCase();
      return (!text || haystack.indexOf(text) !== -1) &&
             (!dept || p.department_code === dept) &&
             (!type || p.person_type === type) &&
             (!status || p.employment_status === status);
    });

    const key = state.sortKey;
    const dir = state.sortDir;
    list.sort(function (a, b) {
      return String(a[key] || '').localeCompare(String(b[key] || '')) * dir;
    });
    return list;
  }

  // ---------- Rendering ----------
  function renderAll() {
    renderStats();
    renderTable();
    renderReports();
    renderProfile();
    renderStudentCard();
    els.unsaved.hidden = !state.dirty;
  }

  function renderStats() {
    els.statTotal.textContent = state.people.length;
    els.statFaculty.textContent = state.people.filter(function (p) { return p.person_type === 'FACULTY'; }).length;
    els.statStaff.textContent = state.people.filter(function (p) { return p.person_type === 'STAFF'; }).length;
    els.statLeave.textContent = state.people.filter(function (p) { return p.employment_status === 'ON_LEAVE'; }).length;
  }

  function statusBadge(code) {
    if (!code) return '<span class="muted">Not set</span>';
    const s = STATUSES.find(function (x) { return x.value === code; });
    if (!s) return '<span class="badge">' + esc(code) + '</span>';
    return '<span class="badge badge-' + s.cls + '">' + s.label + '</span>';
  }

  function typeBadge(type) {
    const isFaculty = type === 'FACULTY';
    return '<span class="badge badge-' + (isFaculty ? 'faculty' : 'staff') + '">' +
           (isFaculty ? 'Faculty' : 'Staff') + '</span>';
  }

  function cell(value, cls) {
    return '<td' + (cls ? ' class="' + cls + '"' : '') + '>' +
           (value ? esc(value) : '<span class="muted">—</span>') + '</td>';
  }

  function renderTable() {
    if (state.people.length === 0) {
      els.rows.innerHTML = '';
      els.empty.hidden = true;
      els.tableCount.textContent = 'No records available';
      return;
    }
    const isAdmin = currentRole() === 'admin';
    const list = getFiltered();
    els.rows.innerHTML = list.map(function (p) {
      return '<tr>' +
        '<td>' + esc(p.faculty_id) + '</td>' +
        cell(p.full_name, 'name') +
        cell(p.designation) +
        cell(p.department_code) +
        cell(p.email, 'muted') +
        cell(p.phone, 'muted col-phone') +
        '<td>' + typeBadge(p.person_type) + '</td>' +
        '<td>' + statusBadge(p.employment_status) + '</td>' +
        (isAdmin
          ? '<td class="actions"><button class="btn btn-danger-text" data-delete="' + esc(p.faculty_id) + '">Delete</button></td>'
          : '') +
        '</tr>';
    }).join('');

    els.empty.hidden = list.length !== 0;
    els.tableCount.textContent = 'Showing ' + list.length + ' of ' + (currentRole() === 'student'
      ? state.people.filter(function (p) { return p.person_type === 'FACULTY'; }).length
      : state.people.length) + ' records';
  }

  function renderProfile() {
    const acc = state.user;
    if (acc && acc.role === 'student') { els.profileCard.innerHTML = ''; return; }
    if (!acc || !acc.linkedId) {
      els.profileCard.innerHTML = '<p class="muted">No profile is linked to this account.</p>';
      return;
    }
    const p = findPerson(acc.linkedId);
    if (!p) {
      els.profileCard.innerHTML = '<p class="muted">Your record could not be found in the directory.</p>';
      return;
    }
    const dept = state.departments.find(function (d) { return d.department_code === p.department_code; });
    const item = function (label, value) {
      return '<div class="profile-item"><dt>' + label + '</dt><dd>' + (value ? esc(value) : '<span class="muted">—</span>') + '</dd></div>';
    };
    els.profileCard.innerHTML =
      '<dl class="profile-list">' +
        item('Full name', p.full_name) +
        item('ID', p.faculty_id) +
        item('Designation', p.designation) +
        item('Department', dept ? dept.department_name : p.department_code) +
        item('Email', p.email) +
        item('Mobile', p.phone) +
        '<div class="profile-item"><dt>Type</dt><dd>' + typeBadge(p.person_type) + '</dd></div>' +
        '<div class="profile-item"><dt>Status</dt><dd>' + statusBadge(p.employment_status) + '</dd></div>' +
      '</dl>';
  }

  function renderBars(container, items) {
    const max = Math.max(1, ...items.map(function (i) { return i.value; }));
    container.innerHTML = items.map(function (i) {
      const pct = (i.value / max) * 100;
      return '<div class="bar-row">' +
        '<span class="bar-label" title="' + esc(i.title || i.label) + '">' + esc(i.label) + '</span>' +
        '<div class="bar-track"><div class="bar ' + (i.cls || '') + '" data-width="' + pct.toFixed(1) + '"></div></div>' +
        '<span class="bar-value">' + i.value + '</span>' +
        '</div>';
    }).join('');
    requestAnimationFrame(function () {
      container.querySelectorAll('.bar').forEach(function (bar) {
        bar.style.width = bar.dataset.width + '%';
      });
    });
  }

  function renderReports() {
    const known = new Set(state.departments.map(function (d) { return d.department_code; }));
    const deptItems = state.departments.map(function (d) {
      return {
        label: d.department_code,
        title: d.department_name,
        value: state.people.filter(function (p) { return p.department_code === d.department_code; }).length
      };
    });
    Array.from(new Set(state.people.map(function (p) { return p.department_code; })))
      .filter(function (c) { return c && !known.has(c); })
      .forEach(function (code) {
        deptItems.push({ label: code, value: state.people.filter(function (p) { return p.department_code === code; }).length });
      });
    deptItems.sort(function (a, b) { return b.value - a.value; });
    renderBars(els.deptBars, deptItems);

    const noDept = state.people.filter(function (p) { return !p.department_code; }).length;
    els.deptNote.textContent = noDept ? noDept + ' records have no department and are not shown in this chart.' : '';

    const statusItems = STATUSES.map(function (s) {
      return {
        label: s.label,
        cls: s.bar,
        value: state.people.filter(function (p) { return p.employment_status === s.value; }).length
      };
    });
    renderBars(els.statusBars, statusItems);

    const noStatus = state.people.filter(function (p) { return !p.employment_status; }).length;
    els.statusNote.textContent = noStatus ? noStatus + ' records have no status and are not shown in this chart.' : '';
  }

  // ---------- Validation ----------
  // Returns an error message, or null. Normalises rec.phone in place.
  function validateRecord(rec, editingId) {
    if (!ID_RE.test(rec.faculty_id)) return 'ID must be FAC or STF followed by 3 to 5 digits (for example FAC013).';
    if (!rec.full_name) return 'Full name is required.';
    if (rec.full_name.length > LIMITS.name) return 'Full name must be ' + LIMITS.name + ' characters or fewer.';
    if (!rec.designation) return 'Designation is required.';
    if (rec.designation.length > LIMITS.designation) return 'Designation must be ' + LIMITS.designation + ' characters or fewer.';
    if (!rec.department_code) return 'Department is required.';
    if (!EMAIL_RE.test(rec.email)) return 'Enter a valid email address, for example name@example.com.';
    if (rec.email.length > LIMITS.email) return 'Email must be ' + LIMITS.email + ' characters or fewer.';
    if (rec.phone) {
      const phone = normalizePhone(rec.phone);
      if (!phone) return 'Enter a Bangladesh mobile number, for example 01712-345678.';
      rec.phone = phone;
    }
    if (state.people.some(function (p) { return p.faculty_id === rec.faculty_id && p.faculty_id !== editingId; })) {
      return 'A record with ID ' + rec.faculty_id + ' already exists.';
    }
    if (state.people.some(function (p) { return p.email === rec.email && p.faculty_id !== editingId; })) {
      return 'Email ' + rec.email + ' is already used by another record.';
    }
    return null;
  }

  // ---------- Add record (administrator) ----------
  function openAddDialog() {
    if (currentRole() !== 'admin') return;
    els.addForm.reset();
    els.formError.textContent = '';
    els.addForm.querySelectorAll('.input').forEach(function (i) { i.classList.remove('invalid'); });
    els.addDialog.showModal();
    els.addForm.querySelector('[name="faculty_id"]').focus();
  }

  function bindAddForm() {
    els.addBtn.addEventListener('click', openAddDialog);
    els.addDialog.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { els.addDialog.close(); });
    });
    els.addForm.addEventListener('submit', function (e) {
      e.preventDefault();
      if (currentRole() !== 'admin') return;
      const fd = new FormData(els.addForm);
      const rec = {};
      FIELDS.forEach(function (f) { rec[f] = String(fd.get(f) || '').trim(); });
      rec.faculty_id = rec.faculty_id.toUpperCase();
      rec.email = rec.email.toLowerCase();
      rec.department_code = rec.department_code.toUpperCase();

      const error = validateRecord(rec, null);
      if (error) {
        els.formError.textContent = error;
        return;
      }
      state.people.push(rec);
      state.dirty = true;
      renderAll();
      els.addDialog.close();
      toast('Record ' + rec.faculty_id + ' added.');
    });
  }

  // ---------- Table actions ----------
  function bindTable() {
    els.rows.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-delete]');
      if (!btn || currentRole() !== 'admin') return;
      const id = btn.dataset.delete;
      const person = findPerson(id);
      if (!person) return;
      if (!window.confirm('Delete ' + person.full_name + ' (' + id + ')?')) return;
      state.people = state.people.filter(function (p) { return p.faculty_id !== id; });
      state.dirty = true;
      renderAll();
      toast('Record ' + id + ' removed.');
    });

    document.querySelectorAll('th[data-sort]').forEach(function (th) {
      th.style.cursor = 'pointer';
      th.addEventListener('click', function () {
        const key = th.dataset.sort;
        state.sortDir = state.sortKey === key ? -state.sortDir : 1;
        state.sortKey = key;
        renderTable();
      });
    });

    [els.search, els.deptFilter, els.typeFilter, els.statusFilter].forEach(function (el) {
      el.addEventListener('input', renderTable);
      el.addEventListener('change', renderTable);
    });
  }

  function exportCSV() {
    if (currentRole() !== 'admin') return;
    const blob = new Blob([toCSV(state.people)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'faculty_staff.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    state.dirty = false;
    els.unsaved.hidden = true;
    toast('Export complete: faculty_staff.csv has been downloaded.');
  }

  // ---------- Navigation ----------
  function bindNav() {
    els.navToggle.addEventListener('click', function () {
      const open = els.siteNav.classList.toggle('open');
      els.navToggle.setAttribute('aria-expanded', String(open));
    });
    els.siteNav.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', function () {
        els.siteNav.classList.remove('open');
        els.navToggle.setAttribute('aria-expanded', 'false');
      });
    });
    window.addEventListener('hashchange', function () {
      const target = document.getElementById(window.location.hash.slice(1));
      if (state.user && target && target.hidden) {
        window.location.hash = ROLE_HOME[state.user.role];
      }
    });
  }

  // ---------- Init ----------
  function init() {
    loadEmbedded();
    bindLogin();
    bindAddForm();
    bindTable();
    bindNav();
    els.exportBtn.addEventListener('click', exportCSV);
    $('year').textContent = new Date().getFullYear();
    restoreSession();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
