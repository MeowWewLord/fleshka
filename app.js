/* dbclient app.js
   Frontend glue for dbclient_backend_full (Express + MySQL)
   If you open HTML via file://, set API_BASE to "http://localhost:3000"
*/
(() => {
  // ================== CONFIG ==================
  const API_BASE = window.API_BASE ?? "";  // "" = same-origin
  const DEMO_MODE = false;                 // set true only if you want demo behavior

  const LS_TOKEN_KEY = "dbClientToken";
  const LS_USER_KEY  = "dbClientUser";

  // ================== STATE ==================
  let authToken = localStorage.getItem(LS_TOKEN_KEY) || null;
  let currentUser = (() => {
    try { return JSON.parse(localStorage.getItem(LS_USER_KEY) || "null"); }
    catch { return null; }
  })();

  let currentDatabase = null;

  // table mode
  let currentTable = null;
  let currentColumns = [];
  let currentPrimaryKey = null;
  let currentRows = [];        // last fetched (unfiltered)
  let viewRows = null;         // rows currently displayed (after filters/sort)
  let editMode = false;

  // routines mode
  let currentMode = "table";   // "table" | "triggers" | "procedures" | "functions"
  let currentObjectType = null;
  let currentRoutineName = null;

  // sorting
  let currentSortColumn = null;
  let currentSortDirection = "asc"; // "asc" | "desc"

  // filters
  let activeFilters = []; // [{col, op, val}]

  // ================== DOM HELPERS ==================
  const $ = (id) => document.getElementById(id);
  const el = {
    appHeader: $("app-header"),
    loginView: $("login-view"),
    mainView: $("main-view"),

    // auth
    loginForm: $("login-form"),
    loginError: $("login-error"),
    registerForm: $("register-form"),
    registerError: $("register-error"),
    showRegisterLink: $("show-register-link"),
    showLoginLink: $("show-login-link"),
    userName: $("user-name"),
    userAvatarLetter: $("user-avatar-letter"),

    // header actions
    dbSelectBtn: $("db-select-btn"),
    searchOpenBtn: $("search-open-btn"),
    accountBtn: $("account-btn"),

    // db modal
    dbModal: $("db-modal"),
    dbModalHint: $("db-modal-hint"),
    dbList: $("db-list"),

    // content
    tablesTitle: $("tables-title"),
    tablesList: $("tables-list"),
    modeLabel: $("mode-label"),
    currentTableName: $("current-table-name"),
    tableMessage: $("table-message"),

    // table actions
    refreshTableBtn: $("refresh-table-btn"),
    editToggleBtn: $("edit-toggle-btn"),
    saveTableBtn: $("save-table-btn"),
    dropColumnBtn: $("drop-column-btn"),
    sortColumnSelect: $("sort-column-select"),
    sortToggleBtn: $("sort-toggle-btn"),
    filterOpenBtn: $("filter-open-btn"),

    // views
    tableActions: $("table-actions"),
    routineActions: $("routine-actions"),
    tableView: $("table-view"),
    routineView: $("routine-view"),

    // table dom
    dataTable: $("data-table"),
    tableHead: $("data-table")?.querySelector("thead"),
    tableBody: $("data-table")?.querySelector("tbody"),

    // routine dom
    routineList: $("routine-list"),
    routineCode: $("routine-code"),
    routineAddBtn: $("routine-add-btn"),
    routineSaveBtn: $("routine-save-btn"),
    routineDeleteBtn: $("routine-delete-btn"),

    // search modal
    searchModal: $("search-modal"),
    searchCloseBtn: $("search-close-btn"),
    searchTerm1: $("search-term-1"),
    searchTerm2: $("search-term-2"),
    searchRunBtn: $("search-run-btn"),
    searchResults: $("search-results"),
    searchFunctionsList: $("search-functions-list"),
    searchRefreshFunctions: $("search-refresh-functions"),

    // account modal
    accountModal: $("account-modal"),
    accountCloseBtn: $("account-close-btn"),
    accountLogoutBtn: $("account-logout-btn"),
    accountName: $("account-name"),
    accountEmail: $("account-email"),
    accountRoleBadge: $("account-role-badge"),
    accountAvatarLetter: $("account-avatar-letter"),
    regReqBlock: $("registration-requests"),
    regReqList: $("registration-requests-list"),

    // filter modal
    filterModal: $("filter-modal"),
    filterRowsWrap: $("filter-rows"),
    filterAddRowBtn: $("filter-add-row-btn"),
    filterApplyBtn: $("filter-apply-btn"),
    filterResetBtn: $("filter-reset-btn"),
    filterCancelBtn: $("filter-cancel-btn"),

    activateObjectBtn: $("activate-object-btn"),
  };

  // ================== CODE FOR ACTIVATING PROCEDURES ==================

// Слушатель клика по кнопке выбора объекта "Процедуры"
document.querySelector('.db-obj-btn[data-obj="procedures"]').addEventListener('click', () => {
  // Показываем кнопку "Активировать объект"
  document.getElementById('activate-object-btn').classList.remove('hidden');
  // Скрываем другие кнопки для объектов базы данных
  document.getElementById('routine-actions').classList.remove('hidden-actions');
  
  // Скрываем кнопку "Активировать объект" для триггеров и функций
  document.getElementById('activate-object-btn').classList.remove('hidden');
  
  // Прячем кнопку "Активировать объект" для триггеров и функций
  document.querySelector('.db-obj-btn[data-obj="triggers"]').addEventListener('click', () => {
    document.getElementById('activate-object-btn').classList.add('hidden');
  });

  document.querySelector('.db-obj-btn[data-obj="functions"]').addEventListener('click', () => {
    document.getElementById('activate-object-btn').classList.add('hidden');
  });
});

document.getElementById('activate-object-btn').addEventListener('click', async () => {
  const procedureName = prompt("Введите название процедуры, которую хотите активировать:");

  if (!procedureName) {
    alert("Название процедуры обязательно!");
    return;
  }

  // Получаем количество аргументов для выбранной процедуры с сервера
  const args = await getProcedureArguments(procedureName);

  if (args.length === 0) {
    alert("Процедура не требует аргументов.");
    return;
  }

  const userArgs = [];

  // Запрашиваем аргументы у пользователя
  for (let i = 0; i < args.length; i++) {
    const param = args[i];
    let userInput = prompt(`Введите значение для аргумента "${param}" для процедуры "${procedureName}":`);

    if (!userInput) {
      alert(`Аргумент "${param}" обязателен!`);
      return;
    }

    userArgs.push(userInput.trim());
  }

// Отправляем запрос на сервер для выполнения процедуры
  try {
    const data = await apiFetch(`/api/databases/${encodeURIComponent(currentDatabase)}/procedures/${encodeURIComponent(procedureName)}/execute`, {
      method: 'POST',
      body: JSON.stringify({ args: userArgs }),
    });

    console.log('Результат выполнения процедуры:', data);

    // Проверяем тип результата и отображаем соответственно
    if (data.result && Array.isArray(data.result) && data.result.length > 0) {
      // Если результат - массив строк (таблица), рендерим как таблицу
      renderProcedureResult(data.result);
    } else if (data.result !== undefined && data.result !== null) {
      // Простой скалярный результат
      alert("Процедура выполнена успешно! Результат: " + JSON.stringify(data.result, null, 2));
    } else if (data.message) {
      // Сообщение об успешном выполнении без результата
      alert(data.message);
    } else {
      alert("Процедура выполнена успешно.");
    }
  } catch (err) {
    console.error('Ошибка выполнения процедуры:', err);
    alert("Ошибка при выполнении процедуры: " + err.message);
  }

// Функция для получения аргументов процедуры с сервера
async function getProcedureArguments(procedureName) {
  try {
    const data = await apiFetch(`/api/databases/${encodeURIComponent(currentDatabase)}/procedures/${encodeURIComponent(procedureName)}/args`);
    return data.args || [];
  } catch (error) {
    console.error('Ошибка получения параметров процедуры:', error);
    return [];
  }
}

// Функция рендеринга результата как таблицы
function renderProcedureResult(data) {
  const modal = document.getElementById('procedure-result-modal');
  if (!modal) {
    console.error('Модальное окно результата не найдено');
    return;
  }

  modal.classList.remove('hidden');
  modal.classList.add('visible');

  const closeBtn = document.getElementById('result-close-btn');
  if (closeBtn) {
    // Remove old listeners by cloning
    const newCloseBtn = closeBtn.cloneNode(true);
    closeBtn.parentNode.replaceChild(newCloseBtn, closeBtn);

    newCloseBtn.addEventListener('click', () => {
      modal.classList.add('hidden');
      modal.classList.remove('visible');
    });
  }

  const table = document.createElement("table");
  table.className = "result-table";
  table.style.width = "100%";
  table.style.borderCollapse = "collapse";

  // Проверяем, что data - массив и не пустой
  if (!Array.isArray(data) || data.length === 0) {
    const resultTableWrapper = document.getElementById('procedure-result-table-wrapper');
    if (resultTableWrapper) {
      resultTableWrapper.innerHTML = "<p>Нет данных для отображения</p>";
    }
    return;
  }

  // Заголовок таблицы
  const thead = document.createElement("thead");
  const trh = document.createElement("tr");

  const cols = Object.keys(data[0]);
  cols.forEach(col => {
    const th = document.createElement("th");
    th.textContent = col;
    th.style.padding = "8px";
    th.style.borderBottom = "2px solid rgba(255,255,255,0.2)";
    th.style.textAlign = "left";
    trh.appendChild(th);
  });

  thead.appendChild(trh);
  table.appendChild(thead);

  // Тело таблицы с данными
  const tbody = document.createElement("tbody");

  data.forEach((row, idx) => {
    const tr = document.createElement("tr");
    if (idx % 2 === 0) {
      tr.style.background = "rgba(255,255,255,0.02)";
    }

    cols.forEach(col => {
      const td = document.createElement("td");
      td.textContent = row[col] !== null && row[col] !== undefined ? row[col] : '';
      td.style.padding = "8px";
      td.style.borderBottom = "1px solid rgba(255,255,255,0.1)";
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });

  table.appendChild(tbody);

  const resultTableWrapper = document.getElementById('procedure-result-table-wrapper');
  if (resultTableWrapper) {
    resultTableWrapper.innerHTML = "";
    resultTableWrapper.appendChild(table);
  }
}

// ==================== MAIN  APP ==================
  function safeText(node, text) {
    if (node) node.textContent = text;
  }

  function setCurrentTableNameLabel(text) {
    if (!el.currentTableName) return;
    const full = String(text || "Не выбрана");
    const MAX_LEN = 10;
    el.currentTableName.title = full;
    el.currentTableName.textContent = full.length > MAX_LEN ? (full.slice(0, MAX_LEN) + "…") : full;
  }

  function showMainUI() {
    el.loginView?.classList.add("hidden");
    el.loginView?.classList.remove("visible");
    el.mainView?.classList.remove("hidden");
    el.mainView?.classList.add("visible");
    el.appHeader?.classList.remove("hidden");
  }

  function showLoginUI() {
    el.mainView?.classList.add("hidden");
    el.mainView?.classList.remove("visible");
    el.appHeader?.classList.add("hidden");
    el.loginView?.classList.remove("hidden");
    el.loginView?.classList.add("visible");
  }

  function persistAuth() {
    if (authToken) localStorage.setItem(LS_TOKEN_KEY, authToken);
    else localStorage.removeItem(LS_TOKEN_KEY);

    if (currentUser) localStorage.setItem(LS_USER_KEY, JSON.stringify(currentUser));
    else localStorage.removeItem(LS_USER_KEY);
  }

  function doLogout() {
    authToken = null;
    currentUser = null;
    persistAuth();

    // reset app state
    currentDatabase = null;
    currentTable = null;
    currentColumns = [];
    currentPrimaryKey = null;
    currentRows = [];
    viewRows = null;
    editMode = false;
    currentMode = "table";
    currentObjectType = null;
    currentRoutineName = null;
    activeFilters = [];
    currentSortColumn = null;
    currentSortDirection = "asc";

    clearTableUI();
    clearRoutineUI();
    updateUserUI();
    showLoginUI();
  }

  async function apiFetch(path, options = {}) {
    const url = API_BASE + path;

    const headers = {
      ...(options.headers || {}),
    };

    const hasBody = options.body !== undefined && options.body !== null;
    if (hasBody && !headers["Content-Type"]) headers["Content-Type"] = "application/json";

    if (authToken) headers["Authorization"] = `Bearer ${authToken}`;

    const resp = await fetch(url, { ...options, headers });

    if (resp.status === 401) {
      doLogout();
      throw new Error("Сессия истекла. Войдите снова.");
    }

    const text = await resp.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; }
    catch { data = { raw: text }; }

    if (!resp.ok) {
      const msg = data?.message || data?.error || `HTTP ${resp.status}`;
      throw new Error(msg);
    }

    return data;
  }

  // ================== UI: USER ==================
  function avatarLetterFor(name) {
    const s = String(name || "").trim();
    return s ? s[0].toUpperCase() : "?";
  }

  function updateUserUI() {
    const username = currentUser?.username || currentUser?.name || "Гость";
    const role = currentUser?.role || "guest";

    safeText(el.userName, currentUser ? `${username} (${role})` : "Не авторизован");
    safeText(el.userAvatarLetter, avatarLetterFor(username));

    safeText(el.accountName, currentUser ? username : "—");
    safeText(el.accountEmail, currentUser?.email || "—");
    safeText(el.accountRoleBadge, currentUser ? role : "—");
    safeText(el.accountAvatarLetter, avatarLetterFor(username));

    // admin-only blocks
    if (el.regReqBlock) {
      const isAdmin = currentUser?.role === "admin";
      el.regReqBlock.classList.toggle("hidden", !isAdmin);
    }
  }

  // ================== MODALS ==================
  function openDbModal() {
    if (!el.dbModal) return;
    el.dbModal.classList.add("visible");
    if (el.dbList) el.dbList.innerHTML = "";
    safeText(el.dbModalHint, "Список доступных баз загружается...");
    loadDatabases();
  }

  function closeDbModal() {
    el.dbModal?.classList.remove("visible");
  }

  function openAccountModal() {
    if (!el.accountModal) return;
    updateUserUI();
    el.accountModal.classList.remove("hidden");

    if (currentUser?.role === "admin") {
      loadRegistrationRequests();
    }
  }

  function closeAccountModal() {
    el.accountModal?.classList.add("hidden");
  }

  function openSearchModal() {
    if (!el.searchModal) return;

    if (!currentDatabase) {
      safeText(el.tableMessage, "Сначала выберите базу данных");
      openDbModal();
      return;
    }

    el.searchModal.classList.remove("hidden");
    // refresh functions list every time
    loadSearchFunctions();
  }

  function closeSearchModal() {
    el.searchModal?.classList.add("hidden");
  }

  function openFilterModal() {
    if (!el.filterModal) return;
    if (!currentTable || !currentColumns.length) return;
    buildFilterUIFromState();
    el.filterModal.classList.remove("hidden");
  }

  function closeFilterModal() {
    el.filterModal?.classList.add("hidden");
  }

  // ================== AUTH ==================
  async function handleLoginSubmit(e) {
    e.preventDefault();
    if (el.loginError) el.loginError.textContent = "";

    const username = document.getElementById("login-username")?.value?.trim() || "";
    const password = document.getElementById("login-password")?.value || "";

    if (!username || !password) {
      safeText(el.loginError, "Введите логин и пароль");
      return;
    }

    if (DEMO_MODE) {
      currentUser = { id: 0, username: "demo", role: "admin", email: "" };
      authToken = null;
      persistAuth();
      updateUserUI();
      showMainUI();
      openDbModal();
      return;
    }

    try {
      const data = await apiFetch("/api/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });

      authToken = data?.token || null;
      currentUser = data?.user || null;
      persistAuth();

      updateUserUI();
      showMainUI();
      openDbModal();
    } catch (err) {
      console.error(err);
      safeText(el.loginError, err.message || "Ошибка входа");
    }
  }

  async function handleRegisterSubmit(e) {
    e.preventDefault();
    if (el.registerError) {
      el.registerError.textContent = "";
      el.registerError.style.color = "";
    }

    const name = document.getElementById("reg-name")?.value?.trim() || "";
    const email = document.getElementById("reg-email")?.value?.trim() || "";
    const pass = document.getElementById("reg-password")?.value || "";
    const pass2 = document.getElementById("reg-password2")?.value || "";

    if (!name || !email || !pass || !pass2) {
      safeText(el.registerError, "Заполните все поля");
      return;
    }
    if (pass !== pass2) {
      safeText(el.registerError, "Пароли не совпадают");
      return;
    }

    if (DEMO_MODE) {
      currentUser = { id: 0, username: name || "demo", role: "admin", email };
      authToken = null;
      persistAuth();
      updateUserUI();
      showMainUI();
      openDbModal();
      return;
    }

    try {
      const data = await apiFetch("/api/register", {
        method: "POST",
        body: JSON.stringify({ name, email, password: pass }),
      });

      // /api/register creates a request (pending)
      if (el.registerError) {
        el.registerError.style.color = "#7CFFB2";
        el.registerError.textContent = data?.message || "Заявка отправлена на рассмотрение администратору";
      }

      el.registerForm?.reset();
      // back to login form
      el.registerForm?.classList.add("hidden");
      el.loginForm?.classList.remove("hidden");
    } catch (err) {
      console.error(err);
      safeText(el.registerError, err.message || "Ошибка регистрации");
    }
  }

  // ================== DB: LIST / SELECT ==================
  async function loadDatabases() {
    if (DEMO_MODE) {
      safeText(el.dbModalHint, "DEMO_MODE: базы отключены");
      return;
    }
    try {
      const data = await apiFetch("/api/databases", { method: "GET" });
      const dbs = data?.databases || [];
      if (!dbs.length) {
        safeText(el.dbModalHint, "Нет доступных баз данных");
      } else {
        safeText(el.dbModalHint, "Выберите базу данных:");
      }
      renderDatabases(dbs);
    } catch (err) {
      console.error(err);
      safeText(el.dbModalHint, err.message || "Не удалось получить список баз данных");
    }
  }

  function renderDatabases(dbs) {
    if (!el.dbList) return;
    el.dbList.innerHTML = "";
    dbs.forEach((db) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "db-item-btn";
      btn.textContent = db;
      btn.addEventListener("click", () => selectDatabase(db));
      el.dbList.appendChild(btn);
    });
  }

  function selectDatabase(dbName) {
    currentDatabase = dbName;
    safeText(el.tablesTitle, `Таблицы (${dbName})`);

    // reset view
    currentTable = null;
    currentColumns = [];
    currentPrimaryKey = null;
    currentRows = [];
    viewRows = null;
    activeFilters = [];
    currentSortColumn = null;
    currentSortDirection = "asc";
    editMode = false;

    clearTableUI();
    clearRoutineUI();

    closeDbModal();
    setMode("table");
    loadTables();
    loadSearchFunctions(); // prepare search side
  }

  async function loadTables() {
    clearTableUI();
    setMode("table");

    if (!currentDatabase) {
      openDbModal();
      return;
    }

    if (DEMO_MODE) {
      safeText(el.tableMessage, "DEMO_MODE: таблицы отключены");
      return;
    }

    try {
      const data = await apiFetch(`/api/databases/${encodeURIComponent(currentDatabase)}/tables`, { method: "GET" });
      const tables = data?.tables || [];
      renderTables(tables);
      safeText(el.tableMessage, tables.length ? "Выберите таблицу слева" : "В этой базе нет таблиц");
    } catch (err) {
      console.error(err);
      safeText(el.tableMessage, err.message || "Ошибка при загрузке списка таблиц");
    }
  }

  function renderTables(tables) {
    if (!el.tablesList) return;
    el.tablesList.innerHTML = "";
    (tables || []).forEach((tbl) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sidebar-btn";
      btn.dataset.table = tbl;
      btn.textContent = tbl;
      btn.addEventListener("click", () => selectTable(tbl));
      el.tablesList.appendChild(btn);
    });
  }

  // ================== MODE SWITCH ==================
  function setMode(mode) {
    currentMode = mode;

    // show/hide groups
    if (mode === "table") {
      el.tableActions?.classList.remove("hidden-actions");
      el.routineActions?.classList.add("hidden-actions");
      if (el.tableView) el.tableView.style.display = "block";
      if (el.routineView) el.routineView.style.display = "none";
      safeText(el.modeLabel, "Таблица");
      setCurrentTableNameLabel(currentTable || "Не выбрана");

      // editing only for table
    } else {
      el.tableActions?.classList.add("hidden-actions");
      el.routineActions?.classList.remove("hidden-actions");
      if (el.tableView) el.tableView.style.display = "none";
      if (el.routineView) el.routineView.style.display = "block";

      let label = "Объекты";
      if (mode === "triggers") label = "Триггеры";
      if (mode === "procedures") label = "Процедуры";
      if (mode === "functions") label = "Функции";
      safeText(el.modeLabel, label);
      setCurrentTableNameLabel(currentDatabase ? `${label} (${currentDatabase})` : label);

      clearRoutineUI();
      if (!currentDatabase) {
        safeText(el.tableMessage, "Сначала выберите базу данных");
        openDbModal();
      } else {
        safeText(el.tableMessage, `Загружается список: ${label.toLowerCase()}`);
        loadObjects(mode);
      }
    }

    updateEditToggleUI();
    applyEditModeToCells();

    // reset sort UI if not table
    if (mode !== "table") {
      currentSortColumn = null;
      currentSortDirection = "asc";
      if (el.sortColumnSelect) el.sortColumnSelect.innerHTML = '<option value="">Сортировать по...</option>';
      updateSortButtonIcon();
    }
  }

  function updateEditToggleUI() {
    if (!el.editToggleBtn) return;

    if (currentMode !== "table") editMode = false;

    const isAdmin = currentUser?.role === "admin";
    el.editToggleBtn.disabled = !isAdmin || currentMode !== "table" || !currentTable;

    el.editToggleBtn.classList.toggle("btn-edit-on", editMode);
    el.editToggleBtn.title = `Режим редактирования: ${editMode ? "вкл" : "выкл"}`;
  }

  // ================== TABLE: LOAD / RENDER ==================
  async function selectTable(tableName) {
    currentTable = tableName;
    setMode("table");
    setCurrentTableNameLabel(tableName);

    // highlight active table button
    Array.from(el.tablesList?.querySelectorAll("button.sidebar-btn") || []).forEach((b) => {
      b.classList.toggle("active", b.dataset.table === tableName);
    });

    await loadTableRows();
  }

  async function loadTableRows() {
    if (!currentDatabase || !currentTable) return;

    safeText(el.tableMessage, "Загрузка данных таблицы...");
    if (DEMO_MODE) return;

    try {
      const data = await apiFetch(
        `/api/databases/${encodeURIComponent(currentDatabase)}/tables/${encodeURIComponent(currentTable)}/rows?limit=200`,
        { method: "GET" }
      );

      currentColumns = data?.columns || [];
      currentPrimaryKey = data?.primaryKey || null;
      currentRows = Array.isArray(data?.rows) ? data.rows : [];
      viewRows = null;
      activeFilters = [];

      buildSortSelect();
      renderTable(getDisplayRows());

      safeText(el.tableMessage, `Загружено строк: ${currentRows.length}` + (currentPrimaryKey ? "" : " (PK не найден)"));
      updateEditToggleUI();
    } catch (err) {
      console.error(err);
      safeText(el.tableMessage, err.message || "Ошибка при загрузке таблицы");
    }
  }

  function clearTableUI() {
    if (el.tablesList) el.tablesList.innerHTML = "";
    if (el.tableHead) el.tableHead.innerHTML = "";
    if (el.tableBody) el.tableBody.innerHTML = "";
    setCurrentTableNameLabel("Не выбрана");
    safeText(el.tableMessage, "");
    if (el.sortColumnSelect) el.sortColumnSelect.innerHTML = '<option value="">Сортировать по...</option>';
    updateSortButtonIcon();
  }

  function getDisplayRows() {
    return viewRows || currentRows;
  }

  function buildSortSelect() {
    if (!el.sortColumnSelect) return;

    el.sortColumnSelect.innerHTML = '<option value="">Сортировать по...</option>';
    currentColumns.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = c;
      el.sortColumnSelect.appendChild(opt);
    });

    // reset state
    currentSortColumn = null;
    currentSortDirection = "asc";
    updateSortButtonIcon();
  }

  function updateSortButtonIcon() {
    if (!el.sortToggleBtn) return;
    el.sortToggleBtn.textContent = (currentSortDirection === "asc") ? "↑" : "↓";
  }

  function applySorting() {
    if (!currentSortColumn) {
      renderTable(getDisplayRows());
      return;
    }

    const rows = [...getDisplayRows()];
    const col = currentSortColumn;
    const dir = currentSortDirection;

    // try infer numeric if all values are numeric-ish
    const isNumeric = rows.every(r => r[col] === null || r[col] === undefined || r[col] === "" || !Number.isNaN(Number(r[col])));

    rows.sort((a, b) => {
      const av = a[col];
      const bv = b[col];

      if (isNumeric) {
        const na = (av === null || av === undefined || av === "") ? -Infinity : Number(av);
        const nb = (bv === null || bv === undefined || bv === "") ? -Infinity : Number(bv);
        return dir === "asc" ? (na - nb) : (nb - na);
      } else {
        const sa = (av === null || av === undefined) ? "" : String(av);
        const sb = (bv === null || bv === undefined) ? "" : String(bv);
        return dir === "asc" ? sa.localeCompare(sb) : sb.localeCompare(sa);
      }
    });

    // keep filtered vs base
    if (viewRows) viewRows = rows;
    else currentRows = rows;

    renderTable(rows);
  }

  function renderTable(rows) {
    if (!el.tableHead || !el.tableBody) return;

    el.tableHead.innerHTML = "";
    el.tableBody.innerHTML = "";

    const isAdmin = currentUser?.role === "admin";

    // ----- header -----
    const headTr = document.createElement("tr");

    currentColumns.forEach((col) => {
      const th = document.createElement("th");
      th.classList.add("th-with-insert");

      const titleSpan = document.createElement("span");
      titleSpan.textContent = col;
      th.appendChild(titleSpan);

      // pretty "+" for inserting a column after this one
      if (isAdmin) {
        attachColumnInsertButton(th, col);
      }

      headTr.appendChild(th);
    });

    const thAct = document.createElement("th");
    thAct.textContent = "Действия";
    headTr.appendChild(thAct);

    el.tableHead.appendChild(headTr);

    // ----- body -----
    (rows || []).forEach((row) => {
      const tr = document.createElement("tr");

      const pkVal = currentPrimaryKey ? row?.[currentPrimaryKey] : null;
      tr.dataset.pkOriginal = pkVal != null ? String(pkVal) : "";
      tr.dataset.new = "0";
      tr.dataset.deleted = "0";

      currentColumns.forEach((col) => {
        const td = document.createElement("td");
        td.dataset.col = col;

        const v = row?.[col];
        td.textContent = (v === null || v === undefined) ? "" : String(v);

        const pkLocked = (currentPrimaryKey && col === currentPrimaryKey);
        td.classList.toggle("pk-cell", !!pkLocked);

        tr.appendChild(td);
      });

      const tdAct = document.createElement("td");
      tdAct.className = "row-actions";

      if (isAdmin) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-secondary small";
        delBtn.title = "Удалить строку";
        delBtn.textContent = "Удалить";
        delBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          markRowDeleted(tr, delBtn);
        });
        tdAct.appendChild(delBtn);
      } else {
        tdAct.textContent = "—";
      }

      tr.appendChild(tdAct);

      if (isAdmin) {
        attachRowInsertButton(tr);
      }

      el.tableBody.appendChild(tr);
    });

    // Bottom "+ add row" placeholder (admin only)
    if (isAdmin && currentMode === "table") {
      appendAddRowPlaceholder();
    }

    applyEditModeToCells();
  }

  // ---- UI helpers for pretty + buttons (match CSS from index.html) ----
  function attachColumnInsertButton(th, afterColumn) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "icon-plus-btn col-insert-btn";
    btn.title = `Добавить столбец справа от "${afterColumn}"`;
    btn.textContent = "+";
    btn.contentEditable = "false";

    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      await addColumnAfter(afterColumn);
    });

    th.appendChild(btn);
  }

  function attachRowInsertButton(tr) {
    const firstCell = tr.querySelector('td[data-col]');
    if (!firstCell) return;

    firstCell.classList.add("row-insert-anchor");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "icon-plus-btn row-insert-btn";
    btn.title = "Добавить строку ниже";
    btn.textContent = "+";
    btn.contentEditable = "false";

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      addNewRowBelow(tr);
    });

    firstCell.appendChild(btn);
  }

  function appendAddRowPlaceholder() {
    if (!el.tableBody) return;

    // avoid duplicates
    const existing = el.tableBody.querySelector('tr.row-add-placeholder');
    if (existing) existing.remove();

    const tr = document.createElement('tr');
    tr.className = 'row-add-placeholder table-add-row';

    const td = document.createElement('td');
    td.colSpan = currentColumns.length + 1;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '+ Добавить строку';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      addNewRowBelow(null);
    });

    td.appendChild(btn);
    tr.appendChild(td);
    el.tableBody.appendChild(tr);
  }

  function addNewRowBelow(referenceTr) {
    if (!el.tableBody) return;
    if (!currentColumns || !currentColumns.length) return;
    if (currentUser?.role !== 'admin') return;

    const tr = document.createElement('tr');
    tr.dataset.new = '1';
    tr.dataset.deleted = '0';
    tr.dataset.pkOriginal = '';

    currentColumns.forEach((col) => {
      const td = document.createElement('td');
      td.dataset.col = col;
      td.textContent = '';

      const pkLocked = (currentPrimaryKey && col === currentPrimaryKey);
      td.classList.toggle('pk-cell', !!pkLocked);

      tr.appendChild(td);
    });

    const tdAct = document.createElement('td');
    tdAct.className = 'row-actions';

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-secondary small';
    delBtn.title = 'Удалить строку';
    delBtn.textContent = 'Удалить';
    delBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      markRowDeleted(tr, delBtn);
    });

    tdAct.appendChild(delBtn);
    tr.appendChild(tdAct);

    attachRowInsertButton(tr);

    const placeholder = el.tableBody.querySelector('tr.row-add-placeholder');

    if (referenceTr && referenceTr.parentNode === el.tableBody) {
      const next = referenceTr.nextSibling;
      if (placeholder && next === placeholder) {
        el.tableBody.insertBefore(tr, placeholder);
      } else if (next) {
        el.tableBody.insertBefore(tr, next);
      } else if (placeholder) {
        el.tableBody.insertBefore(tr, placeholder);
      } else {
        el.tableBody.appendChild(tr);
      }
    } else {
      if (placeholder) el.tableBody.insertBefore(tr, placeholder);
      else el.tableBody.appendChild(tr);
    }

    applyEditModeToCells();
  }

  function markRowDeleted(tr, btn) {
    if (!tr) return;

    // If it is a new (unsaved) row — just remove
    if (tr.dataset.new === '1') {
      tr.remove();
      return;
    }

    const nowDeleted = tr.dataset.deleted === '1' ? '0' : '1';
    tr.dataset.deleted = nowDeleted;
    tr.classList.toggle('row-deleted', nowDeleted === '1');

    if (btn) {
      btn.title = (nowDeleted === '1') ? 'Восстановить строку' : 'Удалить строку';
      btn.textContent = (nowDeleted === '1') ? 'Восстановить' : 'Удалить';
    }
  }

  function applyEditModeToCells() {
    if (!el.tableBody) return;
    const isAdmin = currentUser?.role === "admin";
    const canEdit = isAdmin && editMode && currentMode === "table";

    Array.from(el.tableBody.querySelectorAll("tr")).forEach((tr) => {
      Array.from(tr.querySelectorAll("td")).forEach((td) => {
        const col = td.dataset.col;
        if (!col) return; // skip actions column
        const pkLocked = (currentPrimaryKey && col === currentPrimaryKey);
        td.contentEditable = String(canEdit && !pkLocked);
        td.classList.toggle("cell-editable", canEdit && !pkLocked);
      });
    });
  }

  function collectRowsFromDOM() {
    if (!el.tableBody) return [];

    const out = [];

    const trs = Array.from(el.tableBody.querySelectorAll('tr'))
      .filter(tr => !tr.classList.contains('row-add-placeholder'));

    const readCellText = (td) => {
      if (!td) return null;
      const clone = td.cloneNode(true);
      clone.querySelectorAll('button').forEach((b) => b.remove());
      const t = clone.textContent;
      return t == null ? '' : String(t).trim();
    };

    for (const tr of trs) {
      const pkOriginal = (tr.dataset.pkOriginal || '').trim() || null;
      const isNew = tr.dataset.new === '1';
      const isDeleted = tr.dataset.deleted === '1' || tr.dataset.deleted === 'true';

      const obj = {
        __pkOriginal: pkOriginal,
        __isNew: isNew,
        __isDeleted: !!isDeleted,
      };

      for (const col of currentColumns) {
        const td = tr.querySelector(`td[data-col="${CSS.escape(col)}"]`);
        obj[col] = readCellText(td);
      }

      out.push(obj);
    }

    return out;
  }

  async function addColumnAfter(afterColumn) {
    if (!currentDatabase || !currentTable) return;
    if (currentUser?.role !== "admin") return;

    const name = prompt("Имя нового столбца (латиница/цифры/_):");
    if (!name) return;

    const type = prompt("Тип столбца (INT, VARCHAR(255), DECIMAL(10,2), DATE, DATETIME, TEXT):", "VARCHAR(255)");
    if (!type) return;

    try {
      await apiFetch(
        `/api/databases/${encodeURIComponent(currentDatabase)}/tables/${encodeURIComponent(currentTable)}/columns`,
        {
          method: "POST",
          body: JSON.stringify({ name, type, afterColumn }),
        }
      );

      await loadTableRows();
      alert("Столбец добавлен");
    } catch (err) {
      console.error(err);
      alert(err.message || "Не удалось добавить столбец");
    }
  }

  async function dropColumn() {
    if (!currentDatabase || !currentTable) return;
    if (currentUser?.role !== "admin") return;

    const col = currentSortColumn || prompt("Введите имя столбца, который нужно удалить:");
    if (!col) return;

    if (!confirm(`Удалить столбец "${col}"?`)) return;

    try {
      await apiFetch(
        `/api/databases/${encodeURIComponent(currentDatabase)}/tables/${encodeURIComponent(currentTable)}/columns/${encodeURIComponent(col)}`,
        { method: "DELETE" }
      );

      await loadTableRows();
      alert("Столбец удалён");
    } catch (err) {
      console.error(err);
      alert(err.message || "Не удалось удалить столбец");
    }
  }

  async function saveTable() {
    if (currentMode !== "table") {
      alert('Эта кнопка сохраняет изменения только в таблицах. Для объектов БД используйте "Сохранить объект".');
      return;
    }
    if (!currentDatabase || !currentTable) {
      alert("Сначала выберите базу данных и таблицу");
      return;
    }
    if (!currentPrimaryKey) {
      alert("У таблицы не найден первичный ключ — сохранение через клиент ограничено.");
      return;
    }
    if (currentUser?.role !== "admin") {
      alert("Только администратор может сохранять изменения");
      return;
    }

    const rowsToSend = collectRowsFromDOM();

    if (!confirm(`Сохранить изменения? (строк: ${rowsToSend.length})`)) return;

    try {
      const data = await apiFetch(
        `/api/databases/${encodeURIComponent(currentDatabase)}/tables/${encodeURIComponent(currentTable)}/rows`,
        {
          method: "PUT",
          body: JSON.stringify({ primaryKey: currentPrimaryKey, rows: rowsToSend }),
        }
      );

      alert(data?.message || "Изменения сохранены");
      await loadTableRows();
    } catch (err) {
      console.error(err);
      alert(err.message || "Ошибка при сохранении");
    }
  }

  // ================== ROUTINES (TRIGGERS/PROCS/FUNCS) ==================
  function clearRoutineUI() {
    if (el.routineList) el.routineList.innerHTML = "";
    if (el.routineCode) el.routineCode.value = "";
    currentRoutineName = null;
  }

  async function loadObjects(type) {
    currentObjectType = type;
    clearRoutineUI();

    if (!currentDatabase) {
      safeText(el.tableMessage, "Сначала выберите базу данных");
      return;
    }

    if (DEMO_MODE) return;

    try {
      const data = await apiFetch(`/api/databases/${encodeURIComponent(currentDatabase)}/${type}`, { method: "GET" });

      // server returns {names, triggers/procedures/functions:[{name}]}
      const names =
        Array.isArray(data?.names) ? data.names :
        Array.isArray(data?.[type]) ? data[type].map(x => x.name) :
        Array.isArray(data?.functions) && type === "functions" ? data.functions.map(x => x.name) :
        [];

      renderRoutineList(names);
      safeText(el.tableMessage, names.length ? `Загружено: ${names.length}` : "Нет объектов данного типа");
    } catch (err) {
      console.error(err);
      safeText(el.tableMessage, err.message || "Ошибка загрузки списка объектов");
    }
  }

  function renderRoutineList(names) {
    if (!el.routineList) return;
    el.routineList.innerHTML = "";

    (names || []).forEach((name) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "routine-btn";
      btn.textContent = name;
      btn.addEventListener("click", () => selectRoutine(name));
      el.routineList.appendChild(btn);
    });
  }

  function highlightRoutineButton(name) {
    Array.from(el.routineList?.querySelectorAll("button.routine-btn") || []).forEach((b) => {
      b.classList.toggle("active", b.textContent === name);
    });
  }

  async function selectRoutine(name) {
    currentRoutineName = name;
    highlightRoutineButton(name);
    setCurrentTableNameLabel(name);
    safeText(el.tableMessage, "Загружаю код объекта...");
    await loadRoutineDefinition(currentObjectType, name);
  }

  async function loadRoutineDefinition(type, name) {
    if (!type || !name) return;
    if (!currentDatabase) return;

    if (DEMO_MODE) return;

    try {
      const data = await apiFetch(
        `/api/databases/${encodeURIComponent(currentDatabase)}/${type}/${encodeURIComponent(name)}`,
        { method: "GET" }
      );

      if (el.routineCode) el.routineCode.value = data?.definition || "";
      safeText(el.tableMessage, 'Измените код при необходимости и нажмите "Сохранить объект"');
    } catch (err) {
      console.error(err);
      safeText(el.tableMessage, err.message || "Ошибка загрузки определения объекта");
    }
  }

  async function saveRoutine() {
    if (!currentDatabase || !currentObjectType) return;
    if (currentUser?.role !== "admin") {
      alert("Только администратор может сохранять объекты БД");
      return;
    }

    const name = currentRoutineName || prompt("Имя объекта:", "");
    if (!name) return;

    const definition = el.routineCode?.value || "";
    if (!definition.trim()) {
      alert("Код объекта пуст");
      return;
    }

    try {
      const data = await apiFetch(
        `/api/databases/${encodeURIComponent(currentDatabase)}/${currentObjectType}/${encodeURIComponent(name)}`,
        {
          method: "PUT",
          body: JSON.stringify({ definition }),
        }
      );

      currentRoutineName = name;
      alert(data?.message || "Сохранено");
      await loadObjects(currentObjectType);
      await loadRoutineDefinition(currentObjectType, name);
    } catch (err) {
      console.error(err);
      alert(err.message || "Ошибка сохранения объекта");
    }
  }

  async function deleteRoutine() {
    if (!currentDatabase || !currentObjectType || !currentRoutineName) {
      alert("Сначала выберите объект");
      return;
    }
    if (currentUser?.role !== "admin") {
      alert("Только администратор может удалять объекты БД");
      return;
    }

    if (!confirm(`Удалить ${currentObjectType} "${currentRoutineName}"?`)) return;

    try {
      const data = await apiFetch(
        `/api/databases/${encodeURIComponent(currentDatabase)}/${currentObjectType}/${encodeURIComponent(currentRoutineName)}`,
        { method: "DELETE" }
      );
      alert(data?.message || "Удалено");
      clearRoutineUI();
      setCurrentTableNameLabel(currentDatabase ? `${el.modeLabel?.textContent || "Объекты"} (${currentDatabase})` : "Объекты");
      await loadObjects(currentObjectType);
    } catch (err) {
      console.error(err);
      alert(err.message || "Ошибка удаления объекта");
    }
  }

  async function addRoutine() {
    if (!currentDatabase || !currentObjectType) {
      alert("Сначала выберите тип объекта (триггеры/процедуры/функции) и базу данных");
      return;
    }
    if (currentUser?.role !== "admin") {
      alert("Только администратор может создавать объекты БД");
      return;
    }

    const name = prompt("Введите имя нового объекта:", "");
    if (!name) return;

    const template =
      currentObjectType === "functions"
        ? `CREATE FUNCTION ${name}() RETURNS INT\nBEGIN\n  RETURN 1;\nEND;`
        : currentObjectType === "procedures"
        ? `CREATE PROCEDURE ${name}()\nBEGIN\n  -- TODO\nEND;`
        : `CREATE TRIGGER ${name} BEFORE INSERT ON your_table\nFOR EACH ROW\nBEGIN\n  -- TODO\nEND;`;

    if (el.routineCode) el.routineCode.value = template;
    currentRoutineName = name;
    highlightRoutineButton(name);
    setCurrentTableNameLabel(name);
    safeText(el.tableMessage, 'Шаблон создан. Нажмите "Сохранить объект", чтобы применить.');
  }

  // ================== SEARCH ==================
async function runSearch() {
  if (!currentDatabase) return;
  const term1 = el.searchTerm1?.value?.trim() || "";
  const term2 = el.searchTerm2?.value?.trim() || "";
  const terms = [term1, term2].filter(Boolean);

  if (terms.length < 2) {
    if (el.searchResults) el.searchResults.innerHTML = '<p class="error-text">Для поиска укажите как минимум две непустые строки.</p>';
    return;
  }

  if (el.searchResults) el.searchResults.innerHTML = '<p class="helper-text">Поиск выполняется...</p>';

  if (DEMO_MODE) return;

  try {
    const data = await apiFetch(`/api/databases/${encodeURIComponent(currentDatabase)}/search`, {
      method: "POST",
      body: JSON.stringify({ terms }),
    });

    // Если результат поиска — это выполнение функции
    if (data.result) {
      renderFunctionResult(data.result);
    } else {
      renderSearchResults(data.results || []);
    }
  } catch (err) {
    console.error(err);
    if (el.searchResults) el.searchResults.innerHTML = `<p class="error-text">${err.message || "Ошибка поиска"}</p>`;
  }
}

function renderSearchResults(blocks) {
  if (!el.searchResults) return;
  el.searchResults.innerHTML = "";  // Очистить старые результаты

  if (!blocks.length) {
    el.searchResults.innerHTML = '<p class="helper-text">Ничего не найдено.</p>';
    return;
  }

  for (const block of blocks) {
    const rows = Array.isArray(block.rows) ? block.rows : [];

    // Создаем карточку для каждого блока
    const card = document.createElement("div");
    card.className = "search-result-card";

    // Заголовок карточки с названием таблицы и количеством найденных строк
    const title = document.createElement("div");
    title.className = "search-result-table";
    title.textContent = `Таблица: ${block.table} (найдено строк: ${rows.length})`;
    card.appendChild(title);

    // Обертка для таблицы
    const wrap = document.createElement("div");
    wrap.className = "search-result-table-wrapper";

    // Создаем таблицу для отображения строк
    const table = document.createElement("table");
    table.className = "search-result-table-mini";

    const thead = document.createElement("thead");
    const tbody = document.createElement("tbody");

    // Добавляем заголовки таблицы
    const cols = rows.length ? Object.keys(rows[0]) : [];
    const trh = document.createElement("tr");
    cols.forEach((col) => {
      const th = document.createElement("th");
      th.textContent = col;
      trh.appendChild(th);
    });
    thead.appendChild(trh);

    // Добавляем строки таблицы
    rows.slice(0, 50).forEach((row) => {
      const tr = document.createElement("tr");
      cols.forEach((col) => {
        const td = document.createElement("td");
        const value = row[col];
        td.textContent = value === null || value === undefined ? "" : String(value);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });

    table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);

    // Если строк больше 50, добавляем уведомление
    if (rows.length > 50) {
      const note = document.createElement("div");
      note.className = "helper-text";
      note.textContent = `Показаны первые 50 строк из ${rows.length}.`;
      wrap.appendChild(note);
    }

    card.appendChild(wrap);
    el.searchResults.appendChild(card);
  }
}

  async function loadSearchFunctions() {
    if (!el.searchFunctionsList) return;
    el.searchFunctionsList.innerHTML = "";
    if (!currentDatabase) return;

    if (DEMO_MODE) return;

    try {
      const data = await apiFetch(`/api/databases/${encodeURIComponent(currentDatabase)}/functions`, { method: "GET" });
      const funcs = (data?.functions || []).map(f => f.name);

      if (!funcs.length) {
        const li = document.createElement("li");
        li.className = "search-func-item";
        li.textContent = "В этой базе нет функций";
        el.searchFunctionsList.appendChild(li);
        return;
      }

      funcs.forEach((name) => {
        const li = document.createElement("li");
        li.className = "search-func-item";

        const span = document.createElement("span");
        span.textContent = name;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn-secondary small";
        btn.textContent = "Выполнить";
        btn.addEventListener("click", () => executeFunction(name));

        li.appendChild(span);
        li.appendChild(btn);
        el.searchFunctionsList.appendChild(li);
      });
    } catch (err) {
      console.error(err);
      const li = document.createElement("li");
      li.className = "search-func-item";
      li.textContent = err.message || "Ошибка загрузки списка функций";
      el.searchFunctionsList.appendChild(li);
    }
  }

async function executeFunction(name) {
  if (!currentDatabase) return;
  if (el.searchResults) el.searchResults.innerHTML = `<p class="helper-text">Выполняется функция ${name}...</p>`;

  if (DEMO_MODE) return;

  try {
    // Получаем аргументы для функции динамически из базы данных
    let args = await getFunctionArgumentsFromDB(currentDatabase, name);

    console.log('Запрашиваемые аргументы:', args);

    // Если функция не требует аргументов, завершаем выполнение
    if (args.length === 0) {
      alert(`Функция "${name}" не требует аргументов.`);
      return;
    }

    // Убираем первый аргумент, если это `null`
    if (args[0] === null) {
      args.shift();  // Убираем первый элемент
      console.warn('Первый аргумент был null и был удален.');
    }

    // Логируем массив аргументов после удаления первого (если это null)
    console.log('Обновленные аргументы:', args);

    // Если в массиве остались аргументы, просим пользователя ввести их
    for (let i = 0; i < args.length; i++) {
      const param = args[i];
      let userInput = prompt(`Введите значение для аргумента "${param}" для функции "${name}":`);

      // Если пользователь не ввел значение, заменяем его на пустое
      if (userInput === null || userInput.trim() === '') {
        userInput = '';  // Можно заменить на любое дефолтное значение
        console.warn(`Аргумент "${param}" не был введен. Используем дефолтное значение.`);
      }

      args[i] = userInput.trim();  // Сохраняем значение в массиве
    }

    console.log('Пользовательские аргументы после ввода:', args);

    // Отправляем запрос на сервер с аргументами
    const data = await apiFetch(
      `/api/databases/${encodeURIComponent(currentDatabase)}/functions/${encodeURIComponent(name)}/execute`,
      {
        method: "POST",
        body: JSON.stringify({ args }),  // Передаем аргументы
      }
    );

    // Логируем ответ от сервера
    console.log('Ответ от сервера:', data);

    // Если результат выполнения функции — это набор строк (rowset), отобразим его как таблицу
    if (Array.isArray(data?.result)) {
      renderFunctionResult(data.result);
    } else {
      // Иначе выводим как текст (например, если это скалярное значение)
      const pre = document.createElement("pre");
      pre.className = "search-result-pre";
      pre.textContent = JSON.stringify(data?.result, null, 2);

      if (el.searchResults) {
        el.searchResults.innerHTML = "";
        el.searchResults.appendChild(pre);
      }
    }
  } catch (err) {
    console.error('Ошибка при выполнении функции:', err);
    if (el.searchResults) el.searchResults.innerHTML = `<p class="error-text">${err.message || "Ошибка выполнения функции"}</p>`;
  }
}

// Функция для получения аргументов функции из базы данных
async function getFunctionArgumentsFromDB(dbName, fnName) {
  try {
    const response = await apiFetch(`/api/databases/${encodeURIComponent(dbName)}/functions/${encodeURIComponent(fnName)}/args`);
    return response.args || [];  // Возвращаем список параметров функции
  } catch (error) {
    console.error('Ошибка получения параметров функции:', error);
    return [];
  }
}


  // ================== ADMIN: REGISTRATION REQUESTS ==================
  async function loadRegistrationRequests() {
    if (!el.regReqList) return;
    if (currentUser?.role !== "admin") return;

    el.regReqList.innerHTML = '<div style="opacity:.7">Загрузка…</div>';

    try {
      const arr = await apiFetch("/api/admin/registration-requests", { method: "GET" });
      const requests = Array.isArray(arr) ? arr : (arr?.requests || []);
      renderRegistrationRequests(requests);
    } catch (err) {
      console.error(err);
      el.regReqList.innerHTML = `<div class="error-text">${err.message || "Не удалось загрузить заявки"}</div>`;
    }
  }

  function renderRegistrationRequests(requests) {
    if (!el.regReqList) return;

    if (!requests.length) {
      el.regReqList.innerHTML = `<div style="opacity:.7">Нет заявок.</div>`;
      return;
    }

    el.regReqList.innerHTML = "";
    for (const r of requests) {
      const row = document.createElement("div");
      row.className = "reg-req-row";
      row.style.display = "flex";
      row.style.alignItems = "center";
      row.style.justifyContent = "space-between";
      row.style.gap = "10px";
      row.style.padding = "10px";
      row.style.marginBottom = "8px";
      row.style.borderRadius = "12px";
      row.style.background = "rgba(255,255,255,0.06)";
      row.style.border = "1px solid rgba(255,255,255,0.08)";

      const left = document.createElement("div");
      left.style.display = "flex";
      left.style.flexDirection = "column";
      left.style.gap = "2px";

      const uname = document.createElement("div");
      uname.textContent = r.username;
      uname.style.fontWeight = "700";

      const email = document.createElement("div");
      email.textContent = r.email || "";
      email.style.opacity = "0.75";
      email.style.fontSize = "12px";

      left.appendChild(uname);
      if (r.email) left.appendChild(email);

      const right = document.createElement("div");
      right.style.display = "flex";
      right.style.gap = "8px";

      const approveBtn = document.createElement("button");
      approveBtn.className = "btn-secondary btn-icon-only";
      approveBtn.title = "Одобрить";
      approveBtn.textContent = "✓";
      approveBtn.addEventListener("click", async () => {
        await apiFetch(`/api/admin/registration-requests/${r.id}`, { method: "POST", body: "{}" });
        await loadRegistrationRequests();
      });

      const rejectBtn = document.createElement("button");
      rejectBtn.className = "btn-secondary btn-icon-only";
      rejectBtn.title = "Отклонить";
      rejectBtn.textContent = "✕";
      rejectBtn.addEventListener("click", async () => {
        if (!confirm(`Отклонить заявку "${r.username}"?`)) return;
        await apiFetch(`/api/admin/registration-requests/${r.id}`, { method: "DELETE" });
        await loadRegistrationRequests();
      });

      right.appendChild(approveBtn);
      right.appendChild(rejectBtn);

      row.appendChild(left);
      row.appendChild(right);
      el.regReqList.appendChild(row);
    }
  }

  // ================== FILTERS ==================
  function buildFilterUIFromState() {
    if (!el.filterRowsWrap) return;
    el.filterRowsWrap.innerHTML = "";
    if (!activeFilters.length) {
      addFilterRowUI();
    } else {
      activeFilters.forEach(f => addFilterRowUI(f));
    }
  }

  function addFilterRowUI(init = null) {
    if (!el.filterRowsWrap) return;

    const row = document.createElement("div");
    row.className = "filter-row";

    const colSelect = document.createElement("select");
    colSelect.className = "filter-select";
    const optEmpty = document.createElement("option");
    optEmpty.value = "";
    optEmpty.textContent = "Столбец...";
    colSelect.appendChild(optEmpty);

    currentColumns.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = c;
      colSelect.appendChild(opt);
    });

    const opSelect = document.createElement("select");
    opSelect.className = "filter-operator";
    [
      { v: "contains", t: "содержит" },
      { v: "eq", t: "=" },
      { v: "neq", t: "≠" },
      { v: "gt", t: ">" },
      { v: "lt", t: "<" },
    ].forEach(o => {
      const opt = document.createElement("option");
      opt.value = o.v;
      opt.textContent = o.t;
      opSelect.appendChild(opt);
    });

    const valInput = document.createElement("input");
    valInput.className = "filter-value-input";
    valInput.placeholder = "значение";

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-secondary small";
    delBtn.textContent = "✕";
    delBtn.title = "Удалить условие";
    delBtn.addEventListener("click", () => row.remove());

    if (init) {
      colSelect.value = init.col || "";
      opSelect.value = init.op || "contains";
      valInput.value = init.val || "";
    }

    row.appendChild(colSelect);
    row.appendChild(opSelect);
    row.appendChild(valInput);
    row.appendChild(delBtn);

    el.filterRowsWrap.appendChild(row);
  }

  function readFiltersFromUI() {
    if (!el.filterRowsWrap) return [];
    const rows = Array.from(el.filterRowsWrap.querySelectorAll(".filter-row"));
    const out = [];
    for (const r of rows) {
      const col = r.querySelector("select.filter-select")?.value || "";
      const op =
        r.querySelector("select.filter-operator")?.value ||
        r.querySelectorAll("select")?.[1]?.value ||
        "contains";
      const val =
        r.querySelector("input.filter-value-input")?.value ??
        r.querySelector("input")?.value ??
        "";
      if (!col || String(val).trim() === "") continue;
      out.push({ col, op, val: String(val) });
    }
    return out;
  }


  function applyFiltersToRows(filters) {
    if (!filters.length) {
      viewRows = null;
      activeFilters = [];
      renderTable(currentRows);
      return;
    }

    activeFilters = filters;

    const filtered = currentRows.filter((row) => {
      return filters.every((f) => {
        const raw = row[f.col];
        const s = raw === null || raw === undefined ? "" : String(raw);

        const v = f.val;
        if (f.op === "contains") return s.toLowerCase().includes(v.toLowerCase());
        if (f.op === "eq") return s === v;
        if (f.op === "neq") return s !== v;

        const a = Number(raw);
        const b = Number(v);
        if (Number.isNaN(a) || Number.isNaN(b)) return false;
        if (f.op === "gt") return a > b;
        if (f.op === "lt") return a < b;

        return true;
      });
    });

    viewRows = filtered;
    renderTable(filtered);

    // keep sort if already selected
    if (currentSortColumn) applySorting();
  }

  // ================== EVENTS ==================
  function wireEvents() {
    // auth
    el.loginForm?.addEventListener("submit", handleLoginSubmit);
    el.registerForm?.addEventListener("submit", handleRegisterSubmit);

    el.showRegisterLink?.addEventListener("click", (e) => {
      e.preventDefault();
      el.loginForm?.classList.add("hidden");
      el.registerForm?.classList.remove("hidden");
      if (el.loginError) el.loginError.textContent = "";
      if (el.registerError) { el.registerError.textContent = ""; el.registerError.style.color = ""; }
    });

    el.showLoginLink?.addEventListener("click", (e) => {
      e.preventDefault();
      el.registerForm?.classList.add("hidden");
      el.loginForm?.classList.remove("hidden");
      if (el.registerError) { el.registerError.textContent = ""; el.registerError.style.color = ""; }
    });

    // header actions
    el.dbSelectBtn?.addEventListener("click", () => {
      if (!DEMO_MODE && !currentUser) {
        showLoginUI();
        return;
      }
      openDbModal();
    });

    el.searchOpenBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      if (!currentUser) { showLoginUI(); return; }
      openSearchModal();
    });

    el.accountBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      if (!currentUser) { showLoginUI(); return; }
      openAccountModal();
    });

    el.accountCloseBtn?.addEventListener("click", (e) => { e.preventDefault(); closeAccountModal(); });
    el.accountLogoutBtn?.addEventListener("click", (e) => { e.preventDefault(); doLogout(); closeAccountModal(); });

    // search modal
    el.searchCloseBtn?.addEventListener("click", (e) => { e.preventDefault(); closeSearchModal(); });
    el.searchRunBtn?.addEventListener("click", (e) => { e.preventDefault(); runSearch(); });
    el.searchRefreshFunctions?.addEventListener("click", (e) => { e.preventDefault(); loadSearchFunctions(); });

    // close modals by ESC
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      closeSearchModal();
      closeAccountModal();
      closeFilterModal();
    });

    // table actions
    el.refreshTableBtn?.addEventListener("click", (e) => { e.preventDefault(); loadTableRows(); });
    el.editToggleBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      if (currentUser?.role !== "admin") return;
      if (currentMode !== "table") return;
      editMode = !editMode;
      updateEditToggleUI();
      applyEditModeToCells();
    });
    el.saveTableBtn?.addEventListener("click", (e) => { e.preventDefault(); saveTable(); });
    el.dropColumnBtn?.addEventListener("click", (e) => { e.preventDefault(); dropColumn(); });

    // sorting
    el.sortColumnSelect?.addEventListener("change", () => {
      currentSortColumn = el.sortColumnSelect.value || null;
      currentSortDirection = "asc";
      updateSortButtonIcon();
      applySorting();
    });

    el.sortToggleBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      if (!currentSortColumn) return;
      currentSortDirection = (currentSortDirection === "asc") ? "desc" : "asc";
      updateSortButtonIcon();
      applySorting();
    });

    // filters
    el.filterOpenBtn?.addEventListener("click", (e) => { e.preventDefault(); openFilterModal(); });
    el.filterAddRowBtn?.addEventListener("click", (e) => { e.preventDefault(); addFilterRowUI(); });
    el.filterCancelBtn?.addEventListener("click", (e) => { e.preventDefault(); closeFilterModal(); });
    el.filterResetBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      activeFilters = [];
      viewRows = null;
      closeFilterModal();
      renderTable(currentRows);
    });
    el.filterApplyBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      const filters = readFiltersFromUI();
      closeFilterModal();
      applyFiltersToRows(filters);
    });

    // routine actions
    el.routineAddBtn?.addEventListener("click", (e) => { e.preventDefault(); addRoutine(); });
    el.routineSaveBtn?.addEventListener("click", (e) => { e.preventDefault(); saveRoutine(); });
    el.routineDeleteBtn?.addEventListener("click", (e) => { e.preventDefault(); deleteRoutine(); });

    // object buttons in sidebar
    Array.from(document.querySelectorAll(".db-obj-btn")).forEach((btn) => {
      btn.addEventListener("click", () => {
        const type = btn.dataset.obj;
        // highlight
        Array.from(document.querySelectorAll(".db-obj-btn")).forEach((b) => b.classList.toggle("active", b === btn));
        setMode(type);
      });
    });
  }

  // ================== INIT ==================
  
    function injectLayoutFixes() {
    const STYLE_ID = "dbclient-runtime-fixes";
    if (document.getElementById(STYLE_ID)) return;

    const css = `/* ===== Runtime layout fixes (injected by app.js) ===== */

/* IMPORTANT:
   В исходном index.html сайдбар скроллится целиком (overflow-y:auto), а #tables-list имеет overflow:visible.
   Из‑за этого длинный список таблиц "выталкивает" блок триггеров/процедур/функций за нижнюю границу.
   Здесь мы делаем наоборот: сайдбар НЕ скроллится, скроллится только список таблиц, а блок объектов закреплён снизу. */

/* Сайдбар должен растягиваться ровно на высоту основной карточки */
#main-view .sidebar {
  height: calc(100vh - 100px);
  max-height: calc(100vh - 100px);
  overflow: hidden !important;
  min-height: 0;
}

/* Верхняя секция (таблицы) занимает всё доступное место */
#main-view .sidebar .sidebar-section:first-child {
  flex: 1 1 auto;
  min-height: 0;
}

/* Скролл только у списка таблиц */
#main-view #tables-list {
  flex: 1 1 auto;
  max-height: none !important;
  min-height: 0;
  overflow-y: auto !important;
  overflow-x: hidden !important;

  /* ВАЖНО: чтобы подсветка/неон (box-shadow) не "резались" overflow-скроллом */
  padding: 12px 10px 14px 8px !important;
  gap: 6px !important;

  /* приятнее на небольших экранах */
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
}

/* Блок "Объекты базы данных" всегда остаётся внизу */
#main-view .sidebar .db-objects-toggle {
  flex: 0 0 auto;
  margin-top: auto;
}

/* РЕЖИМ ОБЪЕКТОВ (триггеры/процедуры/функции): скролл у списка имён */
#main-view .routine-layout { min-height: 0; }
#main-view .routine-sidebar { min-height: 0; overflow: hidden; }
#main-view #routine-list {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none !important;
  overflow-y: auto !important;
  overflow-x: hidden !important;

  /* не режем подсветку элементов */
  padding: 12px 10px 14px 8px !important;
  gap: 6px !important;

  scrollbar-gutter: stable;
  overscroll-behavior: contain;
}

/* Таблица: горизонтальная + вертикальная прокрутка */
#main-view #table-view { overflow: auto; }
#main-view .data-table-shell { overflow: auto; }
#main-view #data-table { width: max-content; min-width: 100%; }`;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = css;
    document.head.appendChild(style);
  }

  // ================== INIT ==================

function init() {
    injectLayoutFixes();
wireEvents();
    updateUserUI();

    if (currentUser) {
      showMainUI();
      // DB selection is required each time; do not auto-open modal if user already working
      // but opening db modal is convenient:
      openDbModal();
    } else {
      showLoginUI();
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
