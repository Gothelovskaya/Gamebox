/*
 * Endereço do Cloudflare Worker que fará a ponte segura com o SteamGridDB.
 * Depois de publicar o Worker, substitua o texto abaixo pela URL dele.
 * Exemplo: https://gamebox-capas.seu-usuario.workers.dev
 */
const COVER_API_BASE = 'https://lingering-star-gamebox-capas.beatrizlaana.workers.dev';


/* SUPABASE — CONFIGURAÇÃO PÚBLICA DO PROJETO
   Use somente Project URL + publishable key (ou anon public key).
   NUNCA coloque service_role / secret key no navegador. */
const SUPABASE_URL = 'COLE_AQUI_A_PROJECT_URL';
const SUPABASE_ANON_KEY = 'COLE_AQUI_A_PUBLISHABLE_OU_ANON_KEY';
const SUPABASE_SITE_URL = 'https://gothelovskaya.github.io/Gamebox/';
const PRINTS_BUCKET = 'gamebox-prints';
const CLOUD_OWNER_KEY = 'gamebox-cloud-owner-v1';
let gameboxSupabase = null;
let authSession = null;
let currentProfile = null;
let lastHandledAuthUser = null;
let cloudSyncTimer = null;
let cloudSyncRunning = false;
let cloudSyncQueued = false;
let applyingCloudData = false;
let publicProfileMode = false;
const requestedPublicUsername = new URLSearchParams(location.search).get('perfil');

function showLandingPage() {
  document.getElementById('landing-page')?.classList.remove('hidden');
  document.querySelector('.layout')?.classList.add('hidden');
  document.querySelector('.mobile-nav')?.classList.add('hidden');
  document.getElementById('mobile-more-menu')?.classList.add('hidden');
  document.getElementById('public-profile-shell')?.classList.add('hidden');
  document.body.classList.remove('public-profile-mode');
  publicProfileMode = false;
}

function showApplication() {
  document.getElementById('landing-page')?.classList.add('hidden');
  document.querySelector('.layout')?.classList.remove('hidden');
  document.querySelector('.mobile-nav')?.classList.remove('hidden');
  document.getElementById('public-profile-shell')?.classList.add('hidden');
  document.body.classList.remove('public-profile-mode');
  publicProfileMode = false;
}

function showPublicProfileShell() {
  document.getElementById('landing-page')?.classList.add('hidden');
  document.querySelector('.layout')?.classList.add('hidden');
  document.querySelector('.mobile-nav')?.classList.add('hidden');
  document.getElementById('mobile-more-menu')?.classList.add('hidden');
  document.getElementById('public-profile-shell')?.classList.remove('hidden');
  document.body.classList.add('public-profile-mode');
  publicProfileMode = true;
  window.scrollTo(0, 0);
}


/* =====================================
   GAMEBOX — SISTEMA PRINCIPAL
===================================== */

const STORAGE_KEY = 'gamebox-library-v2';

let games = [];
let currentPage = 'home';
let detailId = null;
let editingId = null;
let selectedBackupFile = null;

const pageNames = {
  home: 'Início',
  all: 'Todos os jogos',
  played: 'Histórias concluídas',
  playing: 'Histórias em andamento',
  wishlist: 'Próximas aventuras',
  favorites: 'Aventuras favoritas',
  stats: 'Estatísticas',
  backup: 'Backup e restauração',
  account: 'Meu perfil'
};

const descriptions = {
  all: 'Todos os seus jogos em um só lugar.',
  played: 'Todas as histórias que você já concluiu.',
  playing: 'Acompanhe as histórias que estão em andamento.',
  wishlist: 'As aventuras que ainda esperam por você.',
  favorites: 'As aventuras mais especiais da sua coleção.'
};

/* CARREGAMENTO E COMPATIBILIDADE */

function normalizeGame(g, index = 0) {
  return {
    ...g,
    id: g.id ?? Date.now() + index,
    name: g.name || 'Jogo sem nome',
    cover: g.cover || '',
    status: g.status || 'wishlist',
    start: g.start || '',
    end: g.end || '',
    rating: Number(g.rating) || 0,
    genre: Array.isArray(g.genre) ? g.genre : (g.genre ? String(g.genre).split(',').map(x => x.trim()).filter(Boolean) : []),
    platform: g.platform || '',
    hours: Number(g.hours ?? g.gameHours ?? 0) || 0,
    favorite: Boolean(g.favorite),
    review: g.review || g.comment || '',
    notes: g.notes || '',
    achievements: Array.isArray(g.achievements)
      ? g.achievements.map(item => typeof item === 'string'
          ? { name: item.trim(), description: '', unlocked: false }
          : {
              name: String(item?.name || '').trim(),
              description: String(item?.description || ''),
              unlocked: Boolean(item?.unlocked)
            }
        ).filter(item => item.name)
      : [],
    prints: Array.isArray(g.prints) ? g.prints : [],
    printMeta: Array.isArray(g.printMeta) ? g.printMeta : [],
    date: g.date || '',
    createdAt: g.createdAt || null
  };
}

try {
  const saved = localStorage.getItem(STORAGE_KEY);
  const oldGames = saved ? JSON.parse(saved) : [];

  games = Array.isArray(oldGames)
    ? oldGames.map(normalizeGame)
    : [];

  if (!saved) {
    const firstVersion = JSON.parse(
      localStorage.getItem('gamebox-games') || '[]'
    );

    if (Array.isArray(firstVersion)) {
      games = firstVersion.map(normalizeGame);
    }
  }
} catch (error) {
  console.error('Erro ao carregar biblioteca:', error);
  games = [];
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(games));
  } catch (error) {
    alert('Não foi possível salvar. O armazenamento do navegador pode estar cheio. Tente remover alguns prints.');
  }

  update();
  if (!applyingCloudData) scheduleCloudSync();
}

/* AUXILIARES */

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[c]);
}

function safeImage(url) {
  if (!url) return '';

  try {
    const parsed = new URL(url, location.href);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

function formatDate(date) {
  if (!date) return 'Não informada';
  return date.split('-').reverse().join('/');
}

function getGame(id) {
  return games.find(g => String(g.id) === String(id));
}

function statusName(status) {
  return pageNames[status] || status;
}

function totalHours() {
  return games.reduce((sum, g) => sum + (Number(g.hours) || 0), 0);
}

function formatHours(value) {
  return Number(value || 0).toLocaleString('pt-BR', {
    maximumFractionDigits: 1
  }) + 'h';
}

function achievementCount(game) {
  const achievements = Array.isArray(game.achievements) ? game.achievements : [];
  return {
    total: achievements.length,
    unlocked: achievements.filter(item => item.unlocked).length
  };
}

function renderAchievementList(game, editable = false) {
  const achievements = Array.isArray(game.achievements) ? game.achievements : [];
  if (!achievements.length) {
    return '<div class="achievement-empty">Nenhuma conquista cadastrada ainda. Adicione as conquistas que deseja acompanhar.</div>';
  }

  return achievements.map((item, index) => `
    <div class="achievement-item ${item.unlocked ? 'is-unlocked' : ''}">
      <div class="achievement-main">
        ${editable
          ? `<input class="achievement-check" type="checkbox" aria-label="Marcar ${escapeHTML(item.name)} como desbloqueada" ${item.unlocked ? 'checked' : ''} onchange="toggleAchievement(${index}, this.checked)">`
          : `<span class="achievement-icon" aria-hidden="true">${item.unlocked ? '🏆' : '🔒'}</span>`}
        <div class="achievement-copy">
          <strong>${escapeHTML(item.name)}</strong>
          ${item.description ? `<p>${escapeHTML(item.description)}</p>` : ''}
          <span class="achievement-state">${item.unlocked ? 'Desbloqueada' : 'Ainda não desbloqueada'}</span>
        </div>
      </div>
      ${editable ? `<button type="button" class="achievement-remove" onclick="removeAchievement(${index})" aria-label="Remover conquista">Remover</button>` : ''}
    </div>
  `).join('');
}

function syncExperienceFields() {
  const game = getGame(detailId);
  if (!game) return;

  const rating = document.getElementById('edit-rating');
  const review = document.getElementById('edit-review');
  const notes = document.getElementById('edit-notes');

  if (rating) game.rating = Number(rating.value);
  if (review) game.review = review.value;
  if (notes) game.notes = notes.value;
}

/* NAVEGAÇÃO */

function toggleMobileMore(forceOpen) {
  const menu = document.getElementById('mobile-more-menu');
  const toggle = document.getElementById('mobile-more-toggle');
  if (!menu || !toggle) return;

  const shouldOpen = typeof forceOpen === 'boolean'
    ? forceOpen
    : menu.classList.contains('hidden');

  menu.classList.toggle('hidden', !shouldOpen);
  toggle.setAttribute('aria-expanded', String(shouldOpen));
  toggle.classList.toggle('active', shouldOpen || ['played', 'playing', 'wishlist', 'stats', 'backup', 'account'].includes(currentPage));
}

function showPage(page) {
  if (!pageNames[page]) return;
  showApplication();

  toggleMobileMore(false);

  currentPage = page;
  detailId = null;

  document.getElementById('home-page').classList.toggle('hidden', page !== 'home');

  document.getElementById('library-page').classList.toggle(
    'hidden',
    !['all', 'played', 'playing', 'wishlist', 'favorites'].includes(page)
  );

  document.getElementById('stats-page').classList.toggle('hidden', page !== 'stats');
  document.getElementById('backup-page').classList.toggle('hidden', page !== 'backup');
  document.getElementById('account-page').classList.toggle('hidden', page !== 'account');
  document.getElementById('public-profile-page').classList.add('hidden');
  document.getElementById('detail-page').classList.add('hidden');

  document.getElementById('breadcrumb').textContent = pageNames[page].toUpperCase();

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.page === page);
  });

  const mobileMoreToggle = document.getElementById('mobile-more-toggle');
  if (mobileMoreToggle) {
    mobileMoreToggle.classList.toggle('active', ['played', 'playing', 'wishlist', 'stats', 'backup', 'account'].includes(page));
  }

  if (['all', 'played', 'playing', 'wishlist', 'favorites'].includes(page)) {
    document.getElementById('library-title').textContent = pageNames[page];
    document.getElementById('library-subtitle').textContent = descriptions[page];
    document.getElementById('search').value = '';
    document.getElementById('platform-filter').value = '';
    document.getElementById('genre-filter').value = '';
    renderGames();
  }

  if (page === 'stats') renderStats();
  if (page === 'backup') updateBackupInfo();
  if (page === 'account') renderAccountPage();

  window.scrollTo(0, 0);
}

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => showPage(btn.dataset.page));
});

function backToLibrary() {
  showPage('all');
}

/* BUSCA AUTOMÁTICA DE CAPAS — AUTOCOMPLETE STEAMGRIDDB VIA CLOUDFLARE WORKER */
let coverSearchTimer = null;
let coverSearchRequestId = 0;
let activeAutocompleteIndex = -1;
let selectedAutoCoverUrl = '';

function getCoverApiBase() {
  const value = String(COVER_API_BASE || '').trim();
  if (!value.startsWith('https://') || value.includes('COLE_A_URL')) return '';
  return value.replace(/\/+$/, '');
}

function clearCoverSearch() {
  if (coverSearchTimer) clearTimeout(coverSearchTimer);
  coverSearchTimer = null;
  coverSearchRequestId++;
  activeAutocompleteIndex = -1;
  selectedAutoCoverUrl = '';

  const status = document.getElementById('cover-search-status');
  const gamesBox = document.getElementById('cover-game-results');
  const gridsBox = document.getElementById('cover-grid-results');
  if (status) {
    status.textContent = '';
    status.classList.remove('is-error');
  }
  if (gamesBox) {
    gamesBox.innerHTML = '';
    gamesBox.hidden = true;
  }
  if (gridsBox) gridsBox.innerHTML = '';
}

function setCoverSearchStatus(message, isError = false) {
  const status = document.getElementById('cover-search-status');
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('is-error', Boolean(isError));
}

function handleGameNameInput() {
  const input = document.getElementById('game-name');
  const gameResults = document.getElementById('cover-game-results');
  const gridResults = document.getElementById('cover-grid-results');
  if (!input || !gameResults || !gridResults) return;

  if (coverSearchTimer) clearTimeout(coverSearchTimer);
  const requestId = ++coverSearchRequestId;
  activeAutocompleteIndex = -1;
  gameResults.innerHTML = '';
  gameResults.hidden = true;
  gridResults.innerHTML = '';

  const coverInput = document.getElementById('game-cover');
  if (selectedAutoCoverUrl && coverInput && coverInput.value.trim() === selectedAutoCoverUrl) {
    coverInput.value = '';
  }
  selectedAutoCoverUrl = '';

  const term = input.value.trim();
  if (term.length < 2) {
    setCoverSearchStatus('Digite pelo menos 2 letras para procurar o jogo.');
    return;
  }

  setCoverSearchStatus('Procurando jogos...');
  coverSearchTimer = setTimeout(() => searchGameCovers(term, requestId), 450);
}

async function searchGameCovers(term, requestId) {
  const apiBase = getCoverApiBase();
  const gameResults = document.getElementById('cover-game-results');
  if (!apiBase) {
    if (requestId === coverSearchRequestId) {
      setCoverSearchStatus('A busca automática ainda não está conectada. Você também pode adicionar uma capa por URL. ', true);
    }
    return;
  }

  try {
    const response = await fetch(`${apiBase}/search?term=${encodeURIComponent(term)}`);
    const payload = await response.json().catch(() => ({}));
    if (requestId !== coverSearchRequestId) return;
    if (!response.ok) throw new Error(payload.error || `Erro ${response.status} ao pesquisar.`);

    const matches = Array.isArray(payload.games) ? payload.games.slice(0, 8) : [];
    gameResults.innerHTML = '';
    if (!matches.length) {
      gameResults.hidden = true;
      setCoverSearchStatus('Não encontrei esse jogo. Tente outro nome ou adicione uma capa por URL.');
      return;
    }

    setCoverSearchStatus('Selecione o jogo correto para ver as capas:');
    gameResults.hidden = false;
    matches.forEach((game, index) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'cover-game-option';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.textContent = game.name;
      option.addEventListener('click', () => selectCoverGame(game));
      gameResults.appendChild(option);
      if (index === 0) option.dataset.first = 'true';
    });
  } catch (error) {
    if (requestId !== coverSearchRequestId) return;
    console.error('Erro na busca de capas:', error);
    gameResults.hidden = true;
    setCoverSearchStatus(error.message || 'Não foi possível buscar jogos. Tente novamente ou use a URL manual.', true);
  }
}

function selectCoverGame(game) {
  const input = document.getElementById('game-name');
  const gameResults = document.getElementById('cover-game-results');
  if (!game || !/^\d+$/.test(String(game.id))) return;

  if (input) input.value = game.name;
  if (gameResults) {
    gameResults.hidden = true;
    gameResults.innerHTML = '';
  }
  if (coverSearchTimer) clearTimeout(coverSearchTimer);
  coverSearchRequestId++;
  activeAutocompleteIndex = -1;
  loadCoverOptions(game.id, game.name);
}

function handleGameNameKeydown(event) {
  const gameResults = document.getElementById('cover-game-results');
  if (!gameResults || gameResults.hidden) return;
  const options = [...gameResults.querySelectorAll('.cover-game-option')];
  if (!options.length) return;

  if (event.key === 'ArrowDown') {
    event.preventDefault();
    activeAutocompleteIndex = (activeAutocompleteIndex + 1) % options.length;
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    activeAutocompleteIndex = activeAutocompleteIndex <= 0 ? options.length - 1 : activeAutocompleteIndex - 1;
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const index = activeAutocompleteIndex >= 0 ? activeAutocompleteIndex : 0;
    options[index].click();
    return;
  } else if (event.key === 'Escape') {
    gameResults.hidden = true;
    activeAutocompleteIndex = -1;
    return;
  } else {
    return;
  }

  options.forEach((option, index) => {
    const active = index === activeAutocompleteIndex;
    option.classList.toggle('active', active);
    option.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

async function loadCoverOptions(gameId, gameName) {
  const requestId = ++coverSearchRequestId;
  const apiBase = getCoverApiBase();
  const gridResults = document.getElementById('cover-grid-results');
  if (!apiBase || !/^\d+$/.test(String(gameId))) return;

  gridResults.innerHTML = '';
  setCoverSearchStatus(`Buscando capas para ${gameName}...`);

  try {
    const response = await fetch(`${apiBase}/grids?gameId=${encodeURIComponent(gameId)}`);
    const payload = await response.json().catch(() => ({}));
    if (requestId !== coverSearchRequestId) return;
    if (!response.ok) throw new Error(payload.error || `Erro ${response.status} ao carregar capas.`);

    const grids = Array.isArray(payload.grids) ? payload.grids : [];
    if (!grids.length) {
      setCoverSearchStatus('Esse jogo não tem capas disponíveis no catálogo. Você pode tentar outra versão ou colar uma URL.', true);
      return;
    }

    setCoverSearchStatus(`${grids.length} opções encontradas para ${gameName}. Clique na capa que deseja usar:`);
    grids.forEach((grid, index) => {
      const imageUrl = safeImage(grid.url);
      const thumbUrl = safeImage(grid.thumb || grid.url);
      if (!imageUrl || !thumbUrl) return;

      const choice = document.createElement('button');
      choice.type = 'button';
      choice.className = 'cover-choice';
      choice.title = `Usar esta capa para ${gameName}`;

      const image = document.createElement('img');
      image.src = thumbUrl;
      image.alt = `Capa ${index + 1} de ${gameName}`;
      image.loading = 'lazy';

      const caption = document.createElement('span');
      caption.textContent = grid.style ? String(grid.style).replaceAll('_', ' ') : `Opção ${index + 1}`;
      choice.append(image, caption);

      choice.addEventListener('click', () => {
        document.querySelectorAll('.cover-choice').forEach(item => item.classList.remove('selected'));
        choice.classList.add('selected');
        document.getElementById('game-cover').value = imageUrl;
        selectedAutoCoverUrl = imageUrl;
        setCoverSearchStatus('Capa selecionada! Ela será salva quando você salvar o jogo.');
      });
      gridResults.appendChild(choice);
    });
  } catch (error) {
    if (requestId !== coverSearchRequestId) return;
    console.error('Erro ao carregar capas:', error);
    setCoverSearchStatus(error.message || 'Não foi possível carregar as capas.', true);
  }
}

const gameNameInput = document.getElementById('game-name');
if (gameNameInput) {
  gameNameInput.addEventListener('input', handleGameNameInput);
  gameNameInput.addEventListener('keydown', handleGameNameKeydown);
}

/* CADASTRO E EDIÇÃO */

function openModal(id = null) {
  editingId = id;
  document.getElementById('game-form').reset();
  clearCoverSearch();

  document.getElementById('modal-title').textContent = id ? 'Editar jogo' : 'Adicionar jogo';

  if (id) {
    const g = getGame(id);
    if (!g) return;

    document.getElementById('game-name').value = g.name;
    document.getElementById('game-cover').value = g.cover || '';
    document.getElementById('game-status').value = g.status;
    document.getElementById('game-start').value = g.start || '';
    document.getElementById('game-end').value = g.end || '';
    document.getElementById('game-rating').value = g.rating || 0;
    document.querySelectorAll('#game-genre-options input').forEach(box => { box.checked = (Array.isArray(g.genre) ? g.genre : String(g.genre || '').split(',').map(x => x.trim())).includes(box.value); });
    document.getElementById('game-platform').value = g.platform || '';
    document.getElementById('game-hours').value = g.hours || '';
    document.getElementById('game-favorite').value = g.favorite ? 'yes' : 'no';
  }

  const modalBackground = document.getElementById('modal-bg');
  modalBackground.hidden = false;
  modalBackground.classList.add('open');
}

function closeModal() {
  const modalBackground = document.getElementById('modal-bg');
  modalBackground.classList.remove('open');
  modalBackground.hidden = true;
  editingId = null;
}

document.getElementById('modal-bg').addEventListener('click', e => {
  if (e.target.id === 'modal-bg') closeModal();
});

document.getElementById('game-form').addEventListener('submit', e => {
  e.preventDefault();

  const name = document.getElementById('game-name').value.trim();
  const status = document.getElementById('game-status').value;
  const start = document.getElementById('game-start').value;
  const end = document.getElementById('game-end').value;
  const hours = Number(document.getElementById('game-hours').value) || 0;

  if (!name) {
    alert('Informe o nome do jogo.');
    return;
  }

  if (start && end && end < start) {
    alert('A data de término não pode ser anterior ao início.');
    return;
  }

  if (hours < 0) {
    alert('As horas jogadas não podem ser negativas.');
    return;
  }

  const existing = editingId ? getGame(editingId) : null;

  const game = {
    id: existing ? existing.id : Date.now(),
    name,
    cover: safeImage(document.getElementById('game-cover').value.trim()),
    status,
    start,
    end,
    hours,
    platform: document.getElementById('game-platform').value,
    rating: Number(document.getElementById('game-rating').value),
    genre: [...document.querySelectorAll('#game-genre-options input:checked')].map(box => box.value),
    favorite: document.getElementById('game-favorite').value === 'yes',
    review: existing?.review || '',
    notes: existing?.notes || '',
    achievements: existing?.achievements || [],
    prints: existing?.prints || [],
    comment: existing?.comment || '',
    date: existing?.date || new Date().toLocaleDateString('pt-BR'),
    createdAt: existing?.createdAt || Date.now()
  };

  if (existing) {
    games = games.map(g => String(g.id) === String(editingId) ? game : g);
  } else {
    games.unshift(game);
  }

  save();
  closeModal();
  showPage(currentPage === 'home' && !existing ? 'home' : 'all');
});

/* PESQUISA, FILTROS E ORDENAÇÃO */

function updateFilterOptions() {
  const platform = document.getElementById('platform-filter');
  const genre = document.getElementById('genre-filter');
  const oldPlatform = platform.value;
  const oldGenre = genre.value;

  const platforms = [...new Set(games.map(g => g.platform).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));

  const genres = [...new Set(games.flatMap(g => Array.isArray(g.genre) ? g.genre : (g.genre ? String(g.genre).split(',').map(x => x.trim()) : [])).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));

  platform.innerHTML = '<option value="">Todas as plataformas</option>' +
    platforms.map(p => `<option value="${escapeHTML(p)}">${escapeHTML(p)}</option>`).join('');

  genre.innerHTML = '<option value="">Todos os gêneros</option>' +
    genres.map(g => `<option value="${escapeHTML(g)}">${escapeHTML(g)}</option>`).join('');

  platform.value = platforms.includes(oldPlatform) ? oldPlatform : '';
  genre.value = genres.includes(oldGenre) ? oldGenre : '';
}

function filteredGames() {
  const term = document.getElementById('search').value.trim().toLowerCase();
  const platform = document.getElementById('platform-filter').value;
  const genre = document.getElementById('genre-filter').value;

  let list = games.filter(g => {
    let matchesPage = currentPage === 'all' ||
      (currentPage === 'favorites' ? g.favorite : g.status === currentPage);

    const matchesSearch =
      (g.name || '').toLowerCase().includes(term) ||
      (Array.isArray(g.genre) ? g.genre.join(' ') : (g.genre || '')).toLowerCase().includes(term) ||
      (g.platform || '').toLowerCase().includes(term);

    return matchesPage && matchesSearch &&
      (!platform || g.platform === platform) &&
      (!genre || (Array.isArray(g.genre) ? g.genre.includes(genre) : String(g.genre || '').split(',').map(x => x.trim()).includes(genre)));
  });

  const sort = document.getElementById('sort-filter').value;

  if (sort === 'az') list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  if (sort === 'za') list.sort((a, b) => b.name.localeCompare(a.name, 'pt-BR'));
  if (sort === 'rating') list.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  if (sort === 'hours') list.sort((a, b) => (b.hours || 0) - (a.hours || 0));
  if (sort === 'recent') list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (sort === 'oldest') list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  return list;
}

['search', 'platform-filter', 'genre-filter', 'sort-filter'].forEach(id => {
  document.getElementById(id).addEventListener('input', renderGames);
  document.getElementById(id).addEventListener('change', renderGames);
});

/* CAPAS E CARDS */

function coverHTML(g) {
  const url = safeImage(g.cover);

  if (url) {
    return `<img class="poster" src="${escapeHTML(url)}" alt="${escapeHTML(g.name)}" loading="lazy" onerror="this.outerHTML='<div class=&quot;poster poster-placeholder&quot;>🎮</div>'">`;
  }

  return '<div class="poster poster-placeholder">🎮</div>';
}

function renderGames() {
  updateFilterOptions();

  const list = filteredGames();

  document.getElementById('result-count').textContent =
    `${list.length} ${list.length === 1 ? 'jogo' : 'jogos'}`;

  document.getElementById('games-grid').innerHTML = list.length
    ? list.map(g => `
      <div class="game-card" onclick="openGameDetail('${String(g.id)}')">
        ${coverHTML(g)}
        <div class="game-name">${escapeHTML(g.name)} ${g.favorite ? '★' : ''}</div>
        <div class="game-status">${statusName(g.status)} ${g.rating ? ' · ' + '★'.repeat(g.rating) : ''}</div>
        <div class="game-genre-tags">${(Array.isArray(g.genre) ? g.genre : (g.genre ? String(g.genre).split(',').map(x => x.trim()) : [])).map(tag => `<span class="genre-tag">${escapeHTML(tag)}</span>`).join('')}</div>
        <div class="game-hours">⏱ ${formatHours(g.hours)}</div>
        <div class="game-actions">
          <button class="small-btn" onclick="event.stopPropagation();toggleFavorite('${String(g.id)}')">${g.favorite ? '★ Favorito' : '☆ Favoritar'}</button>
          <button class="small-btn" onclick="event.stopPropagation();editGame('${String(g.id)}')">Editar</button>
        </div>
      </div>
    `).join('')
    : '<div class="empty">🎮<br><br>Nenhum jogo encontrado.<br>Adicione um jogo ou altere os filtros.</div>';
}

function editGame(id) {
  openModal(id);
}

/* FAVORITOS E EXCLUSÃO */

function toggleFavorite(id) {
  const g = getGame(id);
  if (!g) return;

  g.favorite = !g.favorite;
  save();

  if (currentPage === 'detail') openGameDetail(id);
}

function removeGame(id) {
  const g = getGame(id);
  if (!g) return;

  if (!confirm(`Deseja excluir ${g.name} da sua biblioteca? Esta ação também apagará seus prints.`)) return;

  games = games.filter(game => String(game.id) !== String(id));
  save();
  showPage('all');
}

/* PAINEL INICIAL E ESTATÍSTICAS */

function update() {
  const count = status => games.filter(g => g.status === status).length;
  const favorites = games.filter(g => g.favorite).length;
  const hours = totalHours();

  document.getElementById('total-played').textContent = count('played');
  document.getElementById('total-playing').textContent = count('playing');
  document.getElementById('total-wishlist').textContent = count('wishlist');
  document.getElementById('total-favorites').textContent = favorites;

  document.getElementById('nav-played').textContent = count('played');
  document.getElementById('nav-playing').textContent = count('playing');
  document.getElementById('nav-wishlist').textContent = count('wishlist');
  document.getElementById('nav-favorites').textContent = favorites;
  document.getElementById('nav-all').textContent = games.length;

  document.getElementById('home-total-hours').textContent = formatHours(hours);
  document.getElementById('home-total-games').textContent = games.length;

  renderFeed();

  if (currentPage === 'stats') renderStats();

  if (['all', 'played', 'playing', 'wishlist', 'favorites'].includes(currentPage)) {
    renderGames();
  }

  if (currentPage === 'backup') {
    updateBackupInfo();
  }
}

function renderFeed() {
  const recent = [...games].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 6);
  document.getElementById('recent-feed').innerHTML = recent.length
    ? recent.map(g => `<div class="recent-card" onclick="openGameDetail('${String(g.id)}')">${coverHTML(g)}<div class="recent-card-info"><strong>${escapeHTML(g.name)}</strong><span>${escapeHTML(statusName(g.status))}</span></div></div>`).join('')
    : '<div class="empty">Sua biblioteca está esperando pelo primeiro jogo!<br><br>Use o botão + Adicionar jogo para começar.</div>';
}

function renderStats() {
  const rated = games.filter(g => Number(g.rating) > 0);

  const average = rated.length
    ? (rated.reduce((sum, g) => sum + Number(g.rating), 0) / rated.length).toFixed(1)
    : '—';

  document.getElementById('stats-games').textContent = games.length;
  document.getElementById('stats-played').textContent = games.filter(g => g.status === 'played').length;
  document.getElementById('stats-hours').textContent = formatHours(totalHours());
  document.getElementById('stats-rating').textContent = average;

  const platforms = {};
  const genres = {};

  games.forEach(g => {
    if (g.platform) platforms[g.platform] = (platforms[g.platform] || 0) + 1;
    for (const item of (Array.isArray(g.genre) ? g.genre : (g.genre ? String(g.genre).split(',').map(x => x.trim()) : []))) genres[item] = (genres[item] || 0) + 1;
  });

  document.getElementById('platform-stats').innerHTML = Object.keys(platforms).length
    ? Object.entries(platforms).sort((a, b) => b[1] - a[1]).map(([name, amount]) =>
      `<div class="statistics-row"><span>${escapeHTML(name)}</span><strong>${amount}</strong></div>`).join('')
    : '<p class="subtitle">Nenhuma plataforma cadastrada ainda.</p>';

  document.getElementById('genre-stats').innerHTML = Object.keys(genres).length
    ? Object.entries(genres).sort((a, b) => b[1] - a[1]).map(([name, amount]) =>
      `<div class="statistics-row"><span>${escapeHTML(name)}</span><strong>${amount}</strong></div>`).join('')
    : '<p class="subtitle">Nenhum gênero cadastrado ainda.</p>';
}

/* PÁGINA INDIVIDUAL */

function openGameDetail(id) {
  const g = getGame(id);
  if (!g) return;

  detailId = g.id;
  currentPage = 'detail';

  document.getElementById('home-page').classList.add('hidden');
  document.getElementById('library-page').classList.add('hidden');
  document.getElementById('stats-page').classList.add('hidden');
  document.getElementById('backup-page').classList.add('hidden');
  document.getElementById('detail-page').classList.remove('hidden');

  document.getElementById('breadcrumb').textContent = 'DETALHES DO JOGO';

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.page === 'all');
  });

  const image = safeImage(g.cover);
  const prints = Array.isArray(g.prints) ? g.prints : [];

  document.getElementById('detail-content').innerHTML = `
    <div class="detail-hero">
      ${image
        ? `<img class="detail-poster" src="${escapeHTML(image)}" alt="${escapeHTML(g.name)}">`
        : '<div class="detail-poster poster-placeholder">🎮</div>'}
      <div>
        <p class="eyebrow">MINHA EXPERIÊNCIA</p>
        <h1 class="detail-title">${escapeHTML(g.name)}</h1>
        <p class="subtitle">${escapeHTML((Array.isArray(g.genre) ? g.genre.join(' · ') : g.genre) || 'Gênero não informado')} ${g.platform ? ' · ' + escapeHTML(g.platform) : ''}</p>
        <div class="detail-meta">
          <span class="detail-pill">${statusName(g.status)}</span>
          ${g.favorite ? '<span class="detail-pill">★ Favorito</span>' : ''}
          <span class="detail-pill">⏱ ${formatHours(g.hours)}</span>
        </div>
        <div class="detail-dates">
          <div class="detail-box"><small>DATA DE INÍCIO</small>${formatDate(g.start)}</div>
          <div class="detail-box"><small>DATA DE TÉRMINO</small>${formatDate(g.end)}</div>
        </div>
      </div>
    </div>

    <div class="detail-section">
      <h3>Minha avaliação</h3>
      <div class="detail-rating">${g.rating ? '★'.repeat(g.rating) + '☆'.repeat(5 - g.rating) : 'Sem avaliação'}</div>
    </div>

    <div class="detail-section">
      <h3>Minha resenha</h3>
      <div class="detail-review">${escapeHTML(g.review || 'Você ainda não escreveu uma resenha para este jogo.')}</div>
    </div>

    <div class="detail-section">
      <h3>Minhas anotações</h3>
      <div class="detail-review">${escapeHTML(g.notes || 'Nenhuma anotação adicionada ainda.')}</div>
    </div>

    <div class="detail-section">
      <div class="section-head">
        <div><h2>Conquistas 🏆</h2><p>Acompanhe as conquistas deste jogo.</p></div>
        <span class="tag">${achievementCount(g).unlocked}/${achievementCount(g).total}</span>
      </div>
      ${achievementCount(g).total
        ? `<div class="achievement-progress"><span style="width:${Math.round(achievementCount(g).unlocked / achievementCount(g).total * 100)}%"></span></div>`
        : ''}
      <div class="achievement-list">${renderAchievementList(g)}</div>
    </div>

    <div class="detail-section">
      <div class="section-head">
        <div><h2>Meus prints 📸</h2><p>Seus momentos favoritos dentro do jogo.</p></div>
        <span class="tag">${prints.length}/10</span>
      </div>
      <label class="upload-btn">
        + Adicionar prints
        <input type="file" id="print-upload" accept="image/*" multiple hidden>
      </label>
      <div class="prints-grid">
        ${prints.map((p, i) => `
          <div class="print-card">
            <img src="${escapeHTML(p)}" alt="Print pessoal do jogo" loading="lazy">
            <button class="print-delete" onclick="deletePrint(${i})">✕</button>
            <button type="button" class="print-share-toggle ${(g.printMeta?.[i]?.isPublic ? 'is-public' : '')}" onclick="togglePrintPublic(${i})">${g.printMeta?.[i]?.isPublic ? '✓ Visível no perfil' : 'Compartilhar no perfil'}</button>
          </div>
        `).join('')}
      </div>
      ${!prints.length ? '<p class="subtitle">Sua galeria ainda está vazia. Adicione seus prints favoritos!</p>' : ''}
    </div>

    <div class="detail-edit-actions">
      <button class="add-btn" onclick="editDetail()">Editar experiência</button>
      <button class="cancel-btn" onclick="editGame('${String(g.id)}')">Editar cadastro</button>
      <button class="cancel-btn" onclick="removeGame('${String(g.id)}')">Excluir jogo</button>
    </div>
    <p class="notice">Anotações e conquistas são privadas. Os prints só aparecem no perfil quando você os compartilha e seu perfil está público.</p>
  `;

  document.getElementById('print-upload').addEventListener('change', uploadPrints);
  window.scrollTo(0, 0);
}

/* EDIÇÃO DA EXPERIÊNCIA */

function editDetail() {
  const g = getGame(detailId);
  if (!g) return;

  document.getElementById('detail-content').innerHTML = `
    <button class="back-btn" onclick="openGameDetail('${String(g.id)}')">← Voltar</button>
    <p class="eyebrow">SUA EXPERIÊNCIA</p>
    <h1 class="page-title">${escapeHTML(g.name)}</h1>
    <p class="subtitle">Registre suas impressões sobre este jogo.</p>

    <div class="detail-section">
      <div class="field">
        <label>Sua nota pessoal</label>
        <select id="edit-rating">
          ${[0,1,2,3,4,5].map(n => `
            <option value="${n}" ${Number(g.rating) === n ? 'selected' : ''}>
              ${n === 0 ? 'Sem nota' : '★'.repeat(n)}
            </option>
          `).join('')}
        </select>
      </div>
      <div class="field">
        <label>Minha resenha</label>
        <textarea id="edit-review" style="min-height:180px" placeholder="Conte sua experiência, o que achou da história, personagens, jogabilidade...">${escapeHTML(g.review || '')}</textarea>
      </div>
      <div class="field">
        <label>Minhas anotações</label>
        <textarea id="edit-notes" style="min-height:130px" placeholder="Momentos especiais, curiosidades e lembranças...">${escapeHTML(g.notes || '')}</textarea>
      </div>

      <div class="detail-section achievement-editor">
        <div class="section-head">
          <div><h2>Conquistas 🏆</h2><p>Adicione e marque as conquistas que desbloqueou.</p></div>
          <span class="tag">${achievementCount(g).unlocked}/${achievementCount(g).total}</span>
        </div>
        <div class="field">
          <label for="achievement-name">Nome da conquista</label>
          <input id="achievement-name" type="text" maxlength="90" placeholder="Ex.: Mestre explorador">
        </div>
        <div class="field">
          <label for="achievement-description">Descrição (opcional)</label>
          <textarea id="achievement-description" maxlength="240" rows="2" placeholder="O que é preciso fazer para conseguir?" style="min-height:65px"></textarea>
        </div>
        <button type="button" class="add-btn" onclick="addAchievement()">+ Adicionar conquista</button>
        <div class="achievement-list">${renderAchievementList(g, true)}</div>
      </div>

      <button class="add-btn" onclick="saveDetail()">Salvar experiência</button>
      <button class="cancel-btn" style="margin-left:8px" onclick="openGameDetail('${String(g.id)}')">Cancelar</button>
    </div>
  `;

  window.scrollTo(0, 0);
}

function addAchievement() {
  const g = getGame(detailId);
  if (!g) return;

  const nameInput = document.getElementById('achievement-name');
  const descriptionInput = document.getElementById('achievement-description');
  const name = nameInput ? nameInput.value.trim() : '';
  const description = descriptionInput ? descriptionInput.value.trim() : '';

  if (!name) {
    alert('Informe o nome da conquista.');
    if (nameInput) nameInput.focus();
    return;
  }

  syncExperienceFields();
  if (!Array.isArray(g.achievements)) g.achievements = [];
  g.achievements.push({ name, description, unlocked: false });

  save();
  editDetail();
}

function toggleAchievement(index, unlocked) {
  const g = getGame(detailId);
  if (!g || !Array.isArray(g.achievements) || !g.achievements[index]) return;

  syncExperienceFields();
  g.achievements[index].unlocked = Boolean(unlocked);
  save();
  editDetail();
}

function removeAchievement(index) {
  const g = getGame(detailId);
  if (!g || !Array.isArray(g.achievements) || !g.achievements[index]) return;

  if (!confirm(`Deseja remover a conquista "${g.achievements[index].name}"?`)) return;

  syncExperienceFields();
  g.achievements.splice(index, 1);
  save();
  editDetail();
}

function saveDetail() {
  const g = getGame(detailId);
  if (!g) return;

  g.rating = Number(document.getElementById('edit-rating').value);
  g.review = document.getElementById('edit-review').value;
  g.notes = document.getElementById('edit-notes').value;

  save();
  openGameDetail(detailId);
}

/* GALERIA DE PRINTS */

function compressPrint(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = e => {
      const img = new Image();

      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 1200 / img.width, 1200 / img.height);

        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);

        resolve(canvas.toDataURL('image/jpeg', 0.75));
      };

      img.onerror = () => reject(new Error('Imagem inválida'));
      img.src = e.target.result;
    };

    reader.onerror = () => reject(new Error('Erro ao ler arquivo'));
    reader.readAsDataURL(file);
  });
}

async function uploadPrints(e) {
  const g = getGame(detailId);
  if (!g) return;

  const files = Array.from(e.target.files);
  const available = 10 - (g.prints || []).length;

  if (available <= 0) {
    alert('Você já atingiu o limite de 10 prints por jogo.');
    return;
  }

  const selected = files.slice(0, available);

  if (files.length > available) {
    alert(`Você pode adicionar apenas mais ${available} print(s).`);
  }

  for (const file of selected) {
    if (!file.type.startsWith('image/')) continue;

    try {
      const data = await compressPrint(file);
      g.prints.push(data);
      if (!Array.isArray(g.printMeta)) g.printMeta = [];
      g.printMeta.push({ isPublic: false, storagePath: null });
    } catch {
      alert('Não foi possível carregar uma das imagens.');
    }
  }

  save();
  openGameDetail(detailId);
}

function deletePrint(index) {
  const g = getGame(detailId);
  if (!g) return;

  if (!confirm('Deseja excluir este print?')) return;

  g.prints.splice(index, 1);
  if (Array.isArray(g.printMeta)) g.printMeta.splice(index, 1);
  save();
  openGameDetail(detailId);
}

/* =====================================
   BACKUP E RESTAURAÇÃO
===================================== */

/* Atualiza a quantidade exibida na página */

function updateBackupInfo() {
  const counter = document.getElementById('backup-game-count');

  if (counter) {
    counter.textContent = `${games.length} ${games.length === 1 ? 'jogo na biblioteca' : 'jogos na biblioteca'}`;
  }
}

/* EXPORTAR BACKUP */

function exportBackup() {
  if (!games.length) {
    const proceed = confirm('Sua biblioteca está vazia. Deseja exportar mesmo assim?');
    if (!proceed) return;
  }

  const backup = {
    app: 'Gamebox',
    version: 1,
    exportedAt: new Date().toISOString(),
    totalGames: games.length,
    games: games
  };

  try {
    const json = JSON.stringify(backup, null, 2);
    const blob = new Blob([json], {
      type: 'application/json;charset=utf-8'
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    const date = new Date().toISOString().slice(0, 10);

    link.href = url;
    link.download = `gamebox-backup-${date}.json`;

    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    console.error('Erro ao exportar backup:', error);
    alert('Não foi possível criar o arquivo de backup.');
  }
}

/* SELEÇÃO DO ARQUIVO */

document.getElementById('backup-file').addEventListener('change', e => {
  const file = e.target.files[0];

  selectedBackupFile = file || null;

  const name = document.getElementById('backup-file-name');
  const button = document.getElementById('import-backup-btn');

  name.textContent = file
    ? file.name
    : 'Nenhum arquivo selecionado.';

  button.disabled = !file;
});

/* EXPLICAÇÃO DA FORMA DE IMPORTAÇÃO */

document.getElementById('backup-mode').addEventListener('change', e => {
  const description = document.getElementById('backup-mode-description');

  if (e.target.value === 'replace') {
    description.textContent =
      'A biblioteca atual será substituída pelos jogos do arquivo selecionado. Os dados atuais serão perdidos, a menos que você tenha um backup deles.';
  } else {
    description.textContent =
      'Os jogos do backup serão adicionados à sua biblioteca. Registros com o mesmo ID serão ignorados, evitando duplicações.';
  }
});

/* VALIDAÇÃO DO BACKUP */

function validateBackup(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('O conteúdo do arquivo não é um objeto JSON válido.');
  }

  if (!Array.isArray(data.games)) {
    throw new Error('Não foi encontrada uma lista de jogos válida no backup.');
  }

  const allowedStatuses = ['played', 'playing', 'wishlist'];

  data.games.forEach((game, index) => {
    if (!game || typeof game !== 'object' || Array.isArray(game)) {
      throw new Error(`O registro número ${index + 1} não é válido.`);
    }

    if (typeof game.name !== 'string' || !game.name.trim()) {
      throw new Error(`O jogo número ${index + 1} não possui um nome válido.`);
    }

    if (game.status && !allowedStatuses.includes(game.status)) {
      throw new Error(`O status do jogo "${game.name}" não é reconhecido.`);
    }

    if (game.prints !== undefined && !Array.isArray(game.prints)) {
      throw new Error(`A galeria de "${game.name}" possui um formato inválido.`);
    }
  });

  return data.games;
}

/* GERA IDs QUE NÃO COLIDEM */

function createUniqueId(usedIds) {
  let id;

  do {
    id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  } while (usedIds.has(String(id)));

  usedIds.add(String(id));
  return id;
}

/* IMPORTAR BACKUP */

async function importBackup() {
  if (!selectedBackupFile) {
    alert('Escolha um arquivo de backup primeiro.');
    return;
  }

  let importedGames;

  try {
    const content = await selectedBackupFile.text();
    const data = JSON.parse(content);

    importedGames = validateBackup(data);
  } catch (error) {
    console.error('Erro ao ler backup:', error);
    alert(`Não foi possível importar o arquivo.\n\n${error.message || 'Verifique se o arquivo é um backup válido do Gamebox.'}`);
    return;
  }

  const mode = document.getElementById('backup-mode').value;

  let newGames = [];
  let message = '';

  if (mode === 'replace') {
    message =
      `Você está prestes a substituir sua biblioteca atual.\n\n` +
      `Jogos atuais: ${games.length}\n` +
      `Jogos no backup: ${importedGames.length}\n\n` +
      `Essa ação não pode ser desfeita. Deseja continuar?`;

    if (!confirm(message)) return;

    const usedIds = new Set();

    newGames = importedGames.map((game, index) => {
      const normalized = normalizeGame(game, index);
      const id = String(normalized.id);

      if (usedIds.has(id)) {
        normalized.id = createUniqueId(usedIds);
      } else {
        usedIds.add(id);
      }

      return normalized;
    });
  } else {
    const existingIds = new Set(games.map(g => String(g.id)));
    const usedIds = new Set(existingIds);

    const additions = [];

    importedGames.forEach((game, index) => {
      const normalized = normalizeGame(game, index);
      const id = String(normalized.id);

      if (existingIds.has(id)) {
        return;
      }

      if (usedIds.has(id)) {
        normalized.id = createUniqueId(usedIds);
      } else {
        usedIds.add(id);
      }

      additions.push(normalized);
    });

    newGames = [...games, ...additions];

    message =
      `Você está prestes a mesclar as bibliotecas.\n\n` +
      `Jogos atuais: ${games.length}\n` +
      `Jogos encontrados no backup: ${importedGames.length}\n` +
      `Novos jogos que serão adicionados: ${additions.length}\n` +
      `Registros repetidos ignorados: ${importedGames.length - additions.length}\n\n` +
      `Deseja continuar?`;

    if (!confirm(message)) return;
  }

  /* Salva primeiro; só altera a memória se o armazenamento funcionar. */

  try {
    const serialized = JSON.stringify(newGames);

    localStorage.setItem(STORAGE_KEY, serialized);

    games = newGames;

    update();
    updateBackupInfo();
    if (authSession?.user) scheduleCloudSync();

    selectedBackupFile = null;
    document.getElementById('backup-file').value = '';
    document.getElementById('backup-file-name').textContent = 'Nenhum arquivo selecionado.';
    document.getElementById('import-backup-btn').disabled = true;

    alert(
      mode === 'replace'
        ? `Biblioteca restaurada com sucesso!\n\n${games.length} jogos importados.`
        : `Bibliotecas mescladas com sucesso!\n\nSua biblioteca agora possui ${games.length} jogos.`
    );

    showPage('home');

  } catch (error) {
    console.error('Erro ao salvar biblioteca importada:', error);

    alert(
      'Não foi possível concluir a importação.\n\n' +
      'O armazenamento do navegador pode estar cheio, especialmente se o backup contém muitos prints.\n\n' +
      'Sua biblioteca atual foi mantida.'
    );
  }
}

/* EVENTOS DOS BOTÕES DE BACKUP */

document.getElementById('export-backup-btn').addEventListener('click', exportBackup);
document.getElementById('import-backup-btn').addEventListener('click', importBackup);

/* INICIALIZAÇÃO */


/* =====================================
   CONTAS, SINCRONIZAÇÃO E PERFIS PÚBLICOS
===================================== */

function supabaseConfigured() {
  return Boolean(
    window.supabase &&
    SUPABASE_URL.startsWith('https://') &&
    !SUPABASE_URL.includes('COLE_AQUI') &&
    SUPABASE_ANON_KEY &&
    !SUPABASE_ANON_KEY.includes('COLE_AQUI')
  );
}

function setFormStatus(id, message, isError = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('is-error', Boolean(isError));
}

function setCloudStatus(message, isError = false) {
  const el = document.getElementById('cloud-sync-status');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('is-error', Boolean(isError));
}

function updateAuthUI() {
  const logged = Boolean(authSession?.user);
  const loginButton = document.getElementById('auth-open-btn');
  const avatarButton = document.getElementById('account-profile-btn');
  if (loginButton) loginButton.classList.toggle('hidden', logged);
  if (avatarButton) avatarButton.classList.toggle('hidden', !logged);
  const avatarLabel = document.getElementById('account-avatar-label');
  if (avatarLabel) {
    const avatar = safeImage(currentProfile?.avatar_url);
    avatarLabel.innerHTML = avatar ? `<img src="${escapeHTML(avatar)}" alt="Foto do perfil">` : escapeHTML((currentProfile?.display_name || currentProfile?.username || authSession?.user?.email || 'G').slice(0,1).toUpperCase());
  }
  const warning = document.getElementById('supabase-config-warning');
  if (warning) warning.classList.toggle('hidden', supabaseConfigured());
}

function openAuthModal(mode = 'login') {
  if (!supabaseConfigured()) {
    alert('A Gamebox ainda está sendo configurada. O cadastro e o login serão liberados depois que a conexão com o Supabase e o banco de dados estiverem prontos.');
    return;
  }
  authMode = ['login', 'signup'].includes(mode) ? mode : 'login';
  renderAuthMode();
  setFormStatus('auth-status', '');
  const authBackground = document.getElementById('auth-modal-bg');
  if (authBackground) {
    authBackground.hidden = false;
    authBackground.classList.add('open');
  }
  document.getElementById('auth-email')?.focus();
}

function closeAuthModal() {
  const authBackground = document.getElementById('auth-modal-bg');
  if (authBackground) {
    authBackground.classList.remove('open');
    authBackground.hidden = true;
  }
}

let authMode = 'login';
function renderAuthMode() {
  const recovery = authMode === 'recovery';
  const signup = authMode === 'signup';
  document.getElementById('auth-modal-title').textContent = recovery ? 'Defina uma nova senha' : (signup ? 'Crie sua conta' : 'Entre na sua conta');
  document.getElementById('auth-submit').textContent = recovery ? 'Salvar nova senha' : (signup ? 'Criar conta' : 'Entrar');
  document.getElementById('auth-switch-mode').textContent = signup ? 'Já tenho uma conta' : 'Criar uma conta';
  document.querySelectorAll('.auth-signup-only').forEach(el => el.classList.toggle('hidden', !signup));
  document.querySelector('.auth-password-entry')?.classList.toggle('hidden', recovery);
  document.getElementById('auth-new-password-wrap')?.classList.toggle('hidden', !recovery);
  document.getElementById('auth-email').required = !recovery;
  document.getElementById('auth-password').required = !recovery;
  document.getElementById('auth-new-password').required = recovery;
  document.getElementById('auth-email').closest('.field')?.classList.toggle('hidden', recovery);
  document.getElementById('auth-switch-mode').classList.toggle('hidden', recovery);
  document.getElementById('auth-forgot').classList.toggle('hidden', signup || recovery);
}
function switchAuthMode() {
  authMode = authMode === 'login' ? 'signup' : 'login';
  renderAuthMode();
  setFormStatus('auth-status', '');
}

async function submitAuth(event) {
  event.preventDefault();
  if (!gameboxSupabase) return;
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  const button = document.getElementById('auth-submit');
  button.disabled = true;
  setFormStatus('auth-status', authMode === 'login' ? 'Entrando...' : 'Criando sua conta...');

  try {
    let result;
    if (authMode === 'recovery') {
      const newPassword = document.getElementById('auth-new-password').value;
      if (newPassword.length < 8) throw new Error('A nova senha precisa ter pelo menos 8 caracteres.');
      result = await gameboxSupabase.auth.updateUser({ password: newPassword });
      if (result.error) throw result.error;
      authMode = 'login';
      renderAuthMode();
      document.getElementById('auth-password').value = '';
      setFormStatus('auth-status', 'Senha atualizada. Você já pode entrar com a nova senha.');
    } else if (authMode === 'signup') {
      const username = document.getElementById('auth-username').value.trim().toLowerCase();
      const displayName = document.getElementById('auth-display-name').value.trim();
      if (!/^[a-z0-9_]{3,24}$/.test(username)) throw new Error('O nome de usuário precisa ter de 3 a 24 caracteres: letras minúsculas, números ou _.');
      if (password.length < 8) throw new Error('Use uma senha com pelo menos 8 caracteres.');
      const availability = await gameboxSupabase.rpc('gamebox_username_available', { candidate_username: username });
      if (availability.error) throw availability.error;
      if (!availability.data) throw new Error('Esse nome de usuário já está em uso. Escolha outro.');
      result = await gameboxSupabase.auth.signUp({
        email,
        password,
        options: { data: { username, display_name: displayName }, emailRedirectTo: SUPABASE_SITE_URL }
      });
      if (result.error) throw result.error;
      if (result.data.session) {
        closeAuthModal();
        showApplication();
        await handleSignedInUser(result.data.session, true);
      } else {
        setFormStatus('auth-status', 'Conta criada! Confira seu e-mail para confirmar o cadastro e depois entre na Gamebox.');
      }
    } else {
      result = await gameboxSupabase.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
      closeAuthModal();
      showApplication();
      await handleSignedInUser(result.data.session, true);
    }
  } catch (error) {
    setFormStatus('auth-status', error.message || 'Não foi possível concluir o acesso.', true);
  } finally {
    button.disabled = false;
  }
}

async function requestPasswordReset() {
  if (!gameboxSupabase) return;
  const email = document.getElementById('auth-email').value.trim();
  if (!email) {
    setFormStatus('auth-status', 'Digite seu e-mail primeiro para receber o link de recuperação.', true);
    document.getElementById('auth-email').focus();
    return;
  }
  try {
    const { error } = await gameboxSupabase.auth.resetPasswordForEmail(email, { redirectTo: SUPABASE_SITE_URL });
    if (error) throw error;
    setFormStatus('auth-status', 'Se o e-mail estiver cadastrado, você receberá as instruções de recuperação.');
  } catch (error) {
    setFormStatus('auth-status', error.message || 'Não foi possível solicitar a recuperação.', true);
  }
}

async function loadOwnProfile() {
  if (!authSession?.user || !gameboxSupabase) return null;
  const { data, error } = await gameboxSupabase.from('profiles').select('*').eq('user_id', authSession.user.id).maybeSingle();
  if (error) throw error;
  currentProfile = data;
  updateAuthUI();
  return data;
}

function renderAccountPage() {
  const loggedIn = Boolean(authSession?.user);
  document.getElementById('account-logged-out')?.classList.toggle('hidden', loggedIn);
  document.getElementById('account-logged-in')?.classList.toggle('hidden', !loggedIn);
  if (!loggedIn) return;
  const profile = currentProfile || {};
  document.getElementById('profile-username').value = profile.username || '';
  document.getElementById('profile-display-name').value = profile.display_name || '';
  document.getElementById('profile-bio').value = profile.bio || '';
  document.getElementById('profile-avatar').value = profile.avatar_url || '';
  document.getElementById('profile-is-public').checked = Boolean(profile.is_public);
  document.getElementById('account-email-label').textContent = `Conta conectada: ${authSession.user.email || ''}`;
  const publicLink = profile.is_public && profile.username ? `${SUPABASE_SITE_URL}?perfil=${encodeURIComponent(profile.username)}` : '';
  document.getElementById('profile-share-link').value = publicLink;
  document.getElementById('copy-profile-link').disabled = !publicLink;
  document.getElementById('profile-share-help').textContent = publicLink ? 'Seu perfil está público. Compartilhe este endereço para que outras pessoas vejam sua biblioteca.' : 'Seu perfil está privado. Ative a opção acima e salve para liberar o link.';
}

async function saveProfile(event) {
  event.preventDefault();
  if (!authSession?.user || !gameboxSupabase) return;
  const username = document.getElementById('profile-username').value.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,24}$/.test(username)) {
    setFormStatus('profile-save-status', 'Use de 3 a 24 letras minúsculas, números ou _.', true);
    return;
  }
  const payload = {
    username,
    display_name: document.getElementById('profile-display-name').value.trim(),
    bio: document.getElementById('profile-bio').value.trim(),
    avatar_url: document.getElementById('profile-avatar').value.trim() || null,
    is_public: document.getElementById('profile-is-public').checked,
    updated_at: new Date().toISOString()
  };
  try {
    setFormStatus('profile-save-status', 'Salvando perfil...');
    const { data, error } = await gameboxSupabase.from('profiles').update(payload).eq('user_id', authSession.user.id).select().single();
    if (error) throw error;
    currentProfile = data;
    updateAuthUI();
    renderAccountPage();
    setFormStatus('profile-save-status', 'Perfil salvo com sucesso.');
  } catch (error) {
    const message = error.code === '23505' ? 'Esse nome de usuário já está sendo usado.' : (error.message || 'Não foi possível salvar o perfil.');
    setFormStatus('profile-save-status', message, true);
  }
}

async function copyProfileLink() {
  const value = document.getElementById('profile-share-link')?.value;
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    setFormStatus('profile-save-status', 'Link copiado!');
  } catch {
    const input = document.getElementById('profile-share-link');
    input.select();
    document.execCommand('copy');
    setFormStatus('profile-save-status', 'Link copiado!');
  }
}

async function signOutGamebox() {
  if (!gameboxSupabase) return;
  const { error } = await gameboxSupabase.auth.signOut();
  if (error) alert(error.message);
  else {
    authSession = null;
    currentProfile = null;
    lastHandledAuthUser = null;
    updateAuthUI();
    renderAccountPage();
    showLandingPage();
    alert('Você saiu da sua conta. A cópia local desta biblioteca continua neste navegador.');
  }
}

function scheduleCloudSync() {
  if (!authSession?.user || !gameboxSupabase || applyingCloudData) return;
  clearTimeout(cloudSyncTimer);
  cloudSyncTimer = setTimeout(() => syncLibraryToCloud().catch(error => {
    console.error('Falha ao sincronizar Gamebox:', error);
    setCloudStatus('Não foi possível sincronizar agora. Seus dados continuam salvos neste navegador.', true);
  }), 900);
}

function stripLocalOnlyFields(game) {
  const data = { ...game };
  delete data.prints;
  delete data.printMeta;
  delete data.notes;
  delete data.achievements;
  return data;
}

async function sha256Hex(blob) {
  const buffer = await blob.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function syncOneGame(game, userId) {
  const row = {
    user_id: userId,
    id: String(game.id),
    name: game.name,
    cover_url: game.cover || '',
    status: game.status || 'wishlist',
    start_date: game.start || null,
    end_date: game.end || null,
    hours: Number(game.hours) || 0,
    platform: game.platform || '',
    rating: Number(game.rating) || 0,
    genres: Array.isArray(game.genre) ? game.genre : [],
    is_favorite: Boolean(game.favorite),
    review: game.review || '',
    created_at_ms: Number(game.createdAt || game.date) || null,
    data: stripLocalOnlyFields(game),
    updated_at: new Date().toISOString()
  };
  const { error: gameError } = await gameboxSupabase.from('games').upsert(row, { onConflict: 'user_id,id' });
  if (gameError) throw gameError;

  const privateRow = {
    user_id: userId,
    game_id: String(game.id),
    notes: game.notes || '',
    achievements: Array.isArray(game.achievements) ? game.achievements : [],
    updated_at: new Date().toISOString()
  };
  const { error: privateError } = await gameboxSupabase.from('game_private_data').upsert(privateRow, { onConflict: 'user_id,game_id' });
  if (privateError) throw privateError;

  if (!Array.isArray(game.prints)) game.prints = [];
  if (!Array.isArray(game.printMeta)) game.printMeta = [];
  const keepPaths = [];
  for (let index = 0; index < game.prints.length; index++) {
    const imageValue = game.prints[index];
    let meta = game.printMeta[index] || { isPublic: false, storagePath: null };
    if (!meta.storagePath && typeof imageValue === 'string' && imageValue.startsWith('data:image/')) {
      const blob = await (await fetch(imageValue)).blob();
      const hash = await sha256Hex(blob);
      const safeGameId = String(game.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
      const path = `${userId}/${safeGameId}/${hash}.jpg`;
      const { error: uploadError } = await gameboxSupabase.storage.from(PRINTS_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: true });
      if (uploadError) throw uploadError;
      meta = { ...meta, storagePath: path };
      game.printMeta[index] = meta;
    }
    if (!meta.storagePath) continue;
    keepPaths.push(meta.storagePath);
    const { error: printError } = await gameboxSupabase.from('game_prints').upsert({
      user_id: userId,
      game_id: String(game.id),
      storage_path: meta.storagePath,
      is_public: Boolean(meta.isPublic),
      position: index
    }, { onConflict: 'user_id,storage_path' });
    if (printError) throw printError;
  }

  const { data: oldPrints, error: oldPrintError } = await gameboxSupabase.from('game_prints').select('storage_path').eq('user_id', userId).eq('game_id', String(game.id));
  if (oldPrintError) throw oldPrintError;
  const removedPaths = (oldPrints || []).map(item => item.storage_path).filter(path => !keepPaths.includes(path));
  if (removedPaths.length) {
    const { error: deletePrintError } = await gameboxSupabase.from('game_prints').delete().eq('user_id', userId).eq('game_id', String(game.id)).in('storage_path', removedPaths);
    if (deletePrintError) throw deletePrintError;
    await gameboxSupabase.storage.from(PRINTS_BUCKET).remove(removedPaths);
  }
}

async function syncLibraryToCloud() {
  if (!authSession?.user || !gameboxSupabase) return;
  if (cloudSyncRunning) { cloudSyncQueued = true; return; }
  cloudSyncRunning = true;
  setCloudStatus('Sincronizando biblioteca...');
  const userId = authSession.user.id;
  try {
    const { data: remoteGames, error } = await gameboxSupabase.from('games').select('id').eq('user_id', userId);
    if (error) throw error;
    const localIds = new Set(games.map(game => String(game.id)));
    const orphanIds = (remoteGames || []).map(row => String(row.id)).filter(id => !localIds.has(id));
    if (orphanIds.length) {
      const { data: orphanPrints } = await gameboxSupabase.from('game_prints').select('storage_path').eq('user_id', userId).in('game_id', orphanIds);
      const paths = (orphanPrints || []).map(item => item.storage_path);
      if (paths.length) await gameboxSupabase.storage.from(PRINTS_BUCKET).remove(paths);
      const { error: deleteError } = await gameboxSupabase.from('games').delete().eq('user_id', userId).in('id', orphanIds);
      if (deleteError) throw deleteError;
    }
    for (const game of games) await syncOneGame(game, userId);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(games));
    localStorage.setItem(CLOUD_OWNER_KEY, userId);
    setCloudStatus('Biblioteca sincronizada.');
  } finally {
    cloudSyncRunning = false;
    if (cloudSyncQueued) {
      cloudSyncQueued = false;
      scheduleCloudSync();
    }
  }
}

async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Não foi possível carregar um print do armazenamento online.'));
    reader.readAsDataURL(blob);
  });
}

async function loadLibraryFromCloud() {
  const userId = authSession.user.id;
  const [{ data: rows, error: gamesError }, { data: privateRows, error: privateError }, { data: printRows, error: printsError }] = await Promise.all([
    gameboxSupabase.from('games').select('*').eq('user_id', userId).order('created_at_ms', { ascending: false, nullsFirst: false }),
    gameboxSupabase.from('game_private_data').select('*').eq('user_id', userId),
    gameboxSupabase.from('game_prints').select('*').eq('user_id', userId).order('position', { ascending: true })
  ]);
  if (gamesError) throw gamesError;
  if (privateError) throw privateError;
  if (printsError) throw printsError;
  const privateMap = new Map((privateRows || []).map(row => [String(row.game_id), row]));
  const printMap = new Map();
  (printRows || []).forEach(row => {
    const key = String(row.game_id);
    if (!printMap.has(key)) printMap.set(key, []);
    printMap.get(key).push(row);
  });
  const loaded = [];
  for (const row of (rows || [])) {
    const priv = privateMap.get(String(row.id)) || {};
    const game = normalizeGame({
      ...(row.data || {}),
      id: row.id, name: row.name, cover: row.cover_url, status: row.status,
      start: row.start_date || '', end: row.end_date || '', hours: row.hours,
      platform: row.platform, rating: row.rating, genre: row.genres || [],
      favorite: row.is_favorite, review: row.review,
      notes: priv.notes || '', achievements: priv.achievements || [],
      createdAt: row.created_at_ms || (row.created_at ? new Date(row.created_at).getTime() : Date.now()),
      prints: [], printMeta: []
    });
    const gamePrintRows = printMap.get(String(row.id)) || [];
    for (const print of gamePrintRows) {
      const { data: file, error: fileError } = await gameboxSupabase.storage.from(PRINTS_BUCKET).download(print.storage_path);
      if (fileError) {
        console.warn('Não foi possível baixar um print:', fileError.message);
        continue;
      }
      game.prints.push(await blobToDataUrl(file));
      game.printMeta.push({ storagePath: print.storage_path, isPublic: Boolean(print.is_public) });
    }
    loaded.push(game);
  }
  applyingCloudData = true;
  games = loaded;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(games));
  localStorage.setItem(CLOUD_OWNER_KEY, userId);
  update();
  updateBackupInfo();
  applyingCloudData = false;
}

async function handleSignedInUser(session, force = false) {
  if (!session?.user || !gameboxSupabase) return;
  const userId = session.user.id;
  if (!force && lastHandledAuthUser === userId) return;
  lastHandledAuthUser = userId;
  authSession = session;
  showApplication();
  updateAuthUI();
  try {
    await loadOwnProfile();
    const owner = localStorage.getItem(CLOUD_OWNER_KEY);
    const { count, error } = await gameboxSupabase.from('games').select('id', { count: 'exact', head: true }).eq('user_id', userId);
    if (error) throw error;
    if ((count || 0) === 0 && games.length > 0 && !owner) {
      const importLocal = confirm(`Encontramos ${games.length} jogo(s) salvos neste navegador. Deseja importar essa biblioteca para sua nova conta?\n\nIsso enviará jogos, resenhas, anotações, conquistas e prints para sua conta. Os prints privados continuarão privados.`);
      if (importLocal) {
        await syncLibraryToCloud();
      } else {
        applyingCloudData = true;
        games = [];
        localStorage.setItem(STORAGE_KEY, '[]');
        applyingCloudData = false;
      }
    } else {
      if (owner && owner !== userId) {
        applyingCloudData = true;
        games = [];
        localStorage.setItem(STORAGE_KEY, '[]');
        applyingCloudData = false;
      }
      await loadLibraryFromCloud();
    }
    update();
    renderAccountPage();
  } catch (error) {
    console.error('Erro ao conectar a biblioteca:', error);
    setCloudStatus(`Não foi possível carregar sua biblioteca: ${error.message}`, true);
    alert(`A conta foi conectada, mas ocorreu um problema ao carregar a biblioteca.\n\n${error.message}\n\nSe as tabelas ainda não foram criadas no Supabase, execute o arquivo SQL do pacote primeiro.`);
  }
}

async function togglePrintPublic(index) {
  const game = getGame(detailId);
  if (!game || !Array.isArray(game.prints) || !game.prints[index]) return;
  if (!authSession?.user) {
    alert('Entre na sua conta Gamebox para compartilhar prints no perfil público.');
    return;
  }
  if (!Array.isArray(game.printMeta)) game.printMeta = [];
  game.printMeta[index] = game.printMeta[index] || { storagePath: null, isPublic: false };
  game.printMeta[index].isPublic = !game.printMeta[index].isPublic;
  save();
  openGameDetail(detailId);
}

function publicGameCard(game) {
  const cover = safeImage(game.cover_url);
  const genres = Array.isArray(game.genres) ? game.genres : [];
  return `<article class="public-game-card">${cover ? `<img src="${escapeHTML(cover)}" alt="${escapeHTML(game.name)}" loading="lazy">` : '<div class="poster poster-placeholder">🎮</div>'}<strong>${escapeHTML(game.name)}</strong><small>${escapeHTML(pageNames[game.status] || game.status || '')}${game.rating ? ` · ${'★'.repeat(game.rating)}` : ''}</small><small>${escapeHTML([game.platform, ...genres].filter(Boolean).join(' · '))}</small></article>`;
}

async function loadPublicProfile(username) {
  showPublicProfileShell();
  const content = document.getElementById('public-profile-content');
  content.innerHTML = '<div class="public-profile-loading">Carregando biblioteca...</div>';
  if (!gameboxSupabase) {
    content.innerHTML = '<div class="public-profile-error">O perfil ainda não pode ser carregado porque a conexão do Supabase não foi configurada neste site.</div>';
    return;
  }
  try {
    const { data: profile, error: profileError } = await gameboxSupabase.from('public_profiles').select('*').eq('username', username.toLowerCase()).maybeSingle();
    if (profileError) throw profileError;
    if (!profile) {
      content.innerHTML = '<div class="public-profile-error">Este perfil não existe ou está privado.</div>';
      return;
    }
    const [{ data: profileGames, error: gamesError }, { data: publicPrints, error: printsError }] = await Promise.all([
      gameboxSupabase.from('public_games').select('*').eq('username', profile.username).order('created_at_ms', { ascending: false, nullsFirst: false }),
      gameboxSupabase.from('public_game_prints').select('*').eq('username', profile.username).order('created_at', { ascending: false })
    ]);
    if (gamesError) throw gamesError;
    if (printsError) throw printsError;
    const list = profileGames || [];
    const favorites = list.filter(game => game.is_favorite);
    const recent = [...list].sort((a,b) => (Number(b.created_at_ms)||0) - (Number(a.created_at_ms)||0)).slice(0,6);
    const reviewed = list.filter(game => String(game.review || '').trim());
    let printMarkup = '';
    if (publicPrints?.length) {
      const paths = publicPrints.map(item => item.storage_path);
      const { data: signed, error: signedError } = await gameboxSupabase.storage.from(PRINTS_BUCKET).createSignedUrls(paths, 3600);
      if (signedError) throw signedError;
      const signedMap = new Map((signed || []).map(item => [item.path, item.signedUrl]));
      printMarkup = publicPrints.map(item => {
        const src = signedMap.get(item.storage_path);
        return src ? `<article class="public-print-card"><img src="${escapeHTML(src)}" loading="lazy" alt="Captura de ${escapeHTML(item.game_name)}"><small>${escapeHTML(item.game_name)}</small></article>` : '';
      }).join('');
    }
    const avatar = safeImage(profile.avatar_url);
    const countStatus = status => list.filter(game => game.status === status).length;
    content.innerHTML = `
      <header class="public-profile-header">
        ${avatar ? `<img class="public-profile-avatar" src="${escapeHTML(avatar)}" alt="Foto de ${escapeHTML(profile.display_name || profile.username)}">` : `<div class="public-profile-avatar">${escapeHTML((profile.display_name || profile.username).slice(0,1).toUpperCase())}</div>`}
        <div><h1>${escapeHTML(profile.display_name || profile.username)}</h1><div class="public-profile-username">@${escapeHTML(profile.username)}</div>${profile.bio ? `<p class="public-profile-bio">${escapeHTML(profile.bio)}</p>` : ''}</div>
      </header>
      <div class="public-profile-stats">
        <div class="public-profile-stat"><strong>${list.length}</strong><span>Jogos</span></div>
        <div class="public-profile-stat"><strong>${countStatus('played')}</strong><span>Histórias concluídas</span></div>
        <div class="public-profile-stat"><strong>${countStatus('playing')}</strong><span>Em andamento</span></div>
        <div class="public-profile-stat"><strong>${favorites.length}</strong><span>Favoritos</span></div>
      </div>
      ${favorites.length ? `<section class="public-section"><h2>Aventuras favoritas</h2><p>Jogos escolhidos para ficar em destaque.</p><div class="public-game-grid">${favorites.map(publicGameCard).join('')}</div></section>` : ''}
      ${recent.length ? `<section class="public-section"><h2>Adicionados recentemente</h2><p>As últimas aventuras desta biblioteca.</p><div class="public-game-grid">${recent.map(publicGameCard).join('')}</div></section>` : ''}
      ${reviewed.length ? `<section class="public-section"><h2>Resenhas</h2><p>Opiniões registradas sobre os jogos.</p><div class="public-review-list">${reviewed.map(game => `<article class="public-review-card"><h3>${escapeHTML(game.name)} ${game.rating ? `· ${'★'.repeat(game.rating)}` : ''}</h3><p>${escapeHTML(game.review)}</p></article>`).join('')}</div></section>` : ''}
      ${printMarkup ? `<section class="public-section"><h2>Capturas de tela 📸</h2><p>Prints que esta pessoa escolheu compartilhar.</p><div class="public-prints-grid">${printMarkup}</div></section>` : ''}
      <section class="public-section"><h2>Biblioteca completa</h2><p>${list.length} jogo(s) na coleção.</p><div class="public-game-grid">${list.map(publicGameCard).join('') || '<div class="public-profile-error">Esta biblioteca ainda não possui jogos públicos.</div>'}</div></section>
      <p class="notice">Perfil público da Gamebox. Anotações e conquistas pessoais não são exibidas.</p>
    `;
  } catch (error) {
    console.error('Erro ao abrir perfil público:', error);
    content.innerHTML = `<div class="public-profile-error">Não foi possível carregar este perfil. ${escapeHTML(error.message || '')}</div>`;
  }
}

async function bootstrapGameboxCloud() {
  const publicUsername = requestedPublicUsername;

  // Links de perfil são páginas independentes: não exibem a biblioteca nem os menus do app.
  if (publicUsername) {
    showPublicProfileShell();
    document.getElementById('public-profile-content').innerHTML = '<div class="public-profile-loading">Carregando perfil...</div>';
  }

  if (!supabaseConfigured()) {
    updateAuthUI();
    if (publicUsername) {
      document.getElementById('public-profile-content').innerHTML = '<div class="public-profile-error">A conexão da Gamebox ainda está sendo configurada. Tente novamente mais tarde.</div>';
    } else {
      showLandingPage();
    }
    return;
  }

  gameboxSupabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  document.getElementById('auth-form').addEventListener('submit', submitAuth);
  renderAuthMode();
  document.getElementById('profile-form').addEventListener('submit', saveProfile);

  const { data: sessionData, error: sessionError } = await gameboxSupabase.auth.getSession();
  if (sessionError) console.error(sessionError);
  authSession = sessionData?.session || null;
  updateAuthUI();

  if (publicUsername) {
    await loadPublicProfile(publicUsername);
    // Não abre a área privada mesmo que o visitante já tenha sessão ativa.
  } else if (authSession) {
    showApplication();
    await handleSignedInUser(authSession);
  } else {
    showLandingPage();
  }

  gameboxSupabase.auth.onAuthStateChange((event, session) => {
    authSession = session;
    updateAuthUI();

    if (event === 'PASSWORD_RECOVERY') {
      authMode = 'recovery';
      renderAuthMode();
      const recoveryBackground = document.getElementById('auth-modal-bg');
      recoveryBackground.hidden = false;
      recoveryBackground.classList.add('open');
    }

    // Em um perfil compartilhado, a navegação pública permanece isolada.
    if (requestedPublicUsername) return;

    setTimeout(() => {
      if (session && event !== 'PASSWORD_RECOVERY') {
        showApplication();
        handleSignedInUser(session).catch(error => console.error(error));
      } else if (!session) {
        currentProfile = null;
        lastHandledAuthUser = null;
        showLandingPage();
        renderAccountPage();
      }
    }, 0);
  });
}
/* O estado local continua disponível até a pessoa entrar na conta.
   No primeiro login, a Gamebox pergunta antes de migrar a biblioteca existente. */

update();
updateBackupInfo();
bootstrapGameboxCloud().catch(error => console.error("Falha ao iniciar a Gamebox Cloud:", error));

// Fechar a janela de autenticação ao clicar fora dela.
document.getElementById('auth-modal-bg').addEventListener('click', event => { if (event.target.id === 'auth-modal-bg') closeAuthModal(); });
