import {mountVehicleMap, mountFleetMap} from './vehicle-map.js';

const $ = id => document.getElementById(id);
const fields = 'id vehicleId model status rate expiresAt startedAt endedAt minutes cost';
const labels = {RESERVED: 'Забронировано', ACTIVE: 'В поездке', CANCELLED: 'Отменено',
  EXPIRED: 'Бронь истекла', COMPLETED: 'Завершено'};
const clock = new Intl.DateTimeFormat('ru-RU', {hour:'2-digit', minute:'2-digit'});
const dateTime = new Intl.DateTimeFormat('ru-RU', {dateStyle:'short', timeStyle:'short'});
const vehicleArt = new Map([
  ['polo', '/assets/polo.webp'],
  ['rio', '/assets/rio.webp'],
  ['haval', '/assets/haval.webp'],
  ['geely', '/assets/geely.webp'],
  ['bmw-740i', '/assets/bmw-740i.webp'],
  ['mercedes-s500', '/assets/mercedes-s500.webp'],
  ['logan', '/assets/logan.webp'],
  ['camry', '/assets/camry.webp'],
  ['audi-a8', '/assets/audi-a8.webp']
]);
const plurals = new Intl.PluralRules('ru');
const carNames = {one: 'автомобиль', few: 'автомобиля', many: 'автомобилей', other: 'автомобиля'};
const specLabels = [
  ['body', 'Кузов'], ['engine', 'Двигатель'], ['horsepower', 'Мощность', ' л. с.'],
  ['transmission', 'Коробка передач'], ['drive', 'Привод'], ['seats', 'Количество мест']
];
const state = {token: sessionStorage.getItem('token') || '', user: null, register: false,
  pendingVehicle: null, category: ''};
let refreshVersion = 0;
let mutating = false;
let catalogSnapshot;
let rentalsSnapshot;
let closeVehicleMap;
let fleet = [];
let fleetSnapshot;
let fleetVisible = false;
let fleetMap;
let serverClock;
let liveRental;
let lastExpiryRefresh;
const rubles = new Intl.NumberFormat('ru-RU');

async function request(query, variables) {
  const headers = {'Content-Type': 'application/json'};
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  const response = await fetch('/graphql', {method:'POST', headers, body: JSON.stringify({query, variables})});
  const result = await response.json();
  if (result.errors?.length || !response.ok) {
    const error = result.errors?.[0];
    throw Object.assign(new Error(error?.message ?? 'Ошибка сервера'), {code: error?.extensions?.code});
  }
  return result.data;
}
function notice(message, error = false) {
  const el = $('notice');
  el.textContent = message;
  el.hidden = !message;
  el.classList.toggle('error', error);
}
function showSession(session) {
  state.user = session?.user ?? null;
  state.token = session?.token ?? '';
  if (session) sessionStorage.setItem('token', state.token);
  else sessionStorage.removeItem('token');
  $('account-label').textContent = state.user ? 'Выйти' : 'Войти';
}
function button(label, action, style = 'secondary') {
  const el = document.createElement('button');
  el.className = style;
  el.textContent = label;
  el.addEventListener('click', action);
  return el;
}
function empty(text) {
  const el = document.createElement('div');
  el.className = 'empty';
  el.textContent = text;
  return el;
}
function book(vehicleId) {
  if (state.user) reserveVehicle(vehicleId);
  else openAuth(vehicleId);
}
function setMapStatus(message) {
  $('map-status').textContent = message;
  $('map-status').hidden = !message;
}
function showVehicle(vehicle, focusMap = false) {
  const dialog = $('vehicle-dialog');
  $('vehicle-title').textContent = vehicle.model;
  $('vehicle-meta').textContent = [vehicle.category, vehicle.plate, vehicle.available ? 'Свободен' : 'Занят'].join(' · ');
  $('vehicle-rate').textContent = vehicle.rate + ' ₽';
  $('vehicle-location').textContent = 'Москва, ' + vehicle.location;
  const photo = $('vehicle-photo');
  const source = vehicleArt.get(vehicle.id);
  photo.hidden = !source;
  if (source) photo.src = source;
  else photo.removeAttribute('src');
  const specs = $('vehicle-specs');
  specs.replaceChildren();
  if (vehicle.specs) {
    for (const [field, label, suffix = ''] of specLabels) {
      const tile = document.createElement('div');
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = vehicle.specs[field] + suffix;
      tile.append(dt, dd);
      specs.append(tile);
    }
  }
  $('vehicle-specs-empty').hidden = Boolean(vehicle.specs);
  const reserve = $('vehicle-reserve');
  reserve.textContent = vehicle.available ? 'Забронировать' : 'Автомобиль занят';
  reserve.disabled = !vehicle.available;
  reserve.onclick = () => {
    dialog.close();
    book(vehicle.id);
  };
  dialog.showModal();
  dialog.scrollTop = 0;
  closeVehicleMap?.();
  closeVehicleMap = undefined;
  const loc = vehicle.position;
  const mapLink = $('map-link');
  mapLink.hidden = !loc;
  $('map-coordinates').textContent = loc ? [loc.latitude, loc.longitude].map(n => n.toFixed(5)).join(' · ') : '';
  if (loc) {
    mapLink.href = 'https://www.openstreetmap.org/?mlat=' + loc.latitude + '&mlon=' + loc.longitude +
      '#map=16/' + loc.latitude + '/' + loc.longitude;
    closeVehicleMap = mountVehicleMap($('vehicle-map'), loc, vehicle.model, setMapStatus);
  } else {
    mapLink.removeAttribute('href');
    setMapStatus('Координаты стоянки пока не указаны.');
  }
  if (focusMap) {
    const heading = $('map-title');
    heading.focus({preventScroll: true});
    heading.scrollIntoView({block: 'nearest'});
  }
}
function renderVehicles(vehicles) {
  const availableOnly = $('available').checked;
  const visible = vehicles.filter(vehicle =>
    (!state.category || vehicle.category === state.category) && (!availableOnly || vehicle.available));
  $('count').textContent = visible.length + ' ' + carNames[plurals.select(visible.length)];
  $('vehicles').replaceChildren(...visible.map(v => {
    const card = $('vehicle-template').content.cloneNode(true);
    card.querySelector('.card').classList.toggle('luxury', v.category === 'Люкс');
    const info = {category:v.category, model:v.model, availability:v.available ? 'Свободен' : 'Занят',
      plate:v.plate, location:v.location, fuel:v.fuel + '%', rate:v.rate + ' ₽'};
    for (const [field, value] of Object.entries(info)) card.querySelector('[data-field="' + field + '"]').textContent = value;
    const art = card.querySelector('.vehicle-image');
    const source = vehicleArt.get(v.id);
    if (source) {
      art.addEventListener('error', () => { art.hidden = true; }, {once: true});
      art.src = source;
    } else art.hidden = true;
    card.querySelector('.availability').classList.toggle('unavailable', !v.available);
    const reserve = card.querySelector('.card-action');
    reserve.disabled = !v.available;
    reserve.querySelector('.action-label').textContent = v.available ? 'Забронировать' : 'Недоступен';
    reserve.onclick = () => book(v.id);
    const details = card.querySelector('.details-trigger');
    details.setAttribute('aria-label', 'Подробнее о ' + v.model);
    details.onclick = () => showVehicle(v);
    const map = card.querySelector('.map-trigger');
    map.setAttribute('aria-label', 'На карте: ' + v.model + ', ' + v.location);
    map.onclick = () => showVehicle(v, true);
    return card;
  }));
  if (!visible.length) $('vehicles').append(empty(
    $('available').checked ? 'По этому фильтру свободных автомобилей нет.' : 'Автомобили не найдены.'
  ));
}
function renderFleetMap() {
  const located = fleet.filter(vehicle => vehicle.position);
  const free = located.filter(vehicle => vehicle.available).length;
  $('fleet-map-count').textContent = located.length + ' на карте · ' + free + ' свободны · ' +
    (located.length - free) + ' заняты';
  if (!fleetVisible || !located.length) return;
  if (!fleetMap) {
    fleetMap = mountFleetMap($('fleet-map'), message => {
      const status = $('fleet-map-status');
      status.textContent = message;
      status.hidden = !message;
    }, showVehicle);
    $('fleet-map-reset').disabled = !fleetMap;
  }
  fleetMap?.update(located);
}
function formatDuration(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const pad = number => String(number).padStart(2, '0');
  const part = pad(minutes) + ':' + pad(seconds % 60);
  return hours ? hours + ':' + part : part;
}
function updateTripClock() {
  if (!liveRental) return;
  const {rental, article, timer, progress, start, cancel, cost, minutes} = liveRental;
  const now = serverClock ? serverClock.time + performance.now() - serverClock.receivedAt : Date.now();
  if (rental.status === 'RESERVED') {
    const remaining = Date.parse(rental.expiresAt) - now;
    const seconds = Math.max(0, Math.ceil(remaining / 1000));
    timer.textContent = formatDuration(seconds);
    progress.value = seconds;
    article.classList.toggle('is-expiring', seconds <= 60);
    start.disabled = cancel.disabled = seconds === 0;
    if (remaining <= -250 && lastExpiryRefresh !== rental.id) {
      lastExpiryRefresh = rental.id;
      refresh();
    }
    return;
  }
  const elapsed = Math.max(0, now - Date.parse(rental.startedAt));
  const billed = Math.max(1, Math.ceil(elapsed / 60000));
  timer.textContent = formatDuration(Math.floor(elapsed / 1000));
  const estimate = rubles.format(billed * rental.rate) + ' ₽';
  if (cost.textContent !== estimate) {
    cost.textContent = estimate;
    minutes.textContent = ' · ' + billed + ' мин к оплате';
  }
}
function renderLiveRental(rental) {
  const article = $('live-rental-template').content.firstElementChild.cloneNode(true);
  const field = name => article.querySelector('[data-live-' + name + ']');
  const active = rental.status === 'ACTIVE';
  article.classList.toggle('is-active', active);
  field('model').textContent = rental.model;
  field('status').textContent = labels[rental.status];
  field('context').textContent = active
    ? 'Поездка началась в ' + clock.format(new Date(rental.startedAt))
    : 'Начните поездку до ' + clock.format(new Date(rental.expiresAt));
  field('clock-label').textContent = active ? 'Время в пути' : 'До окончания брони';
  field('rate').textContent = rubles.format(rental.rate) + ' ₽';
  field('estimate').hidden = !active;
  const photo = article.querySelector('img');
  const source = vehicleArt.get(rental.vehicleId);
  photo.hidden = !source;
  if (source) photo.src = source;
  const progress = field('progress');
  progress.hidden = active;
  const actions = article.querySelector('.actions');
  const start = button('Начать поездку', () => transition('startRental', rental.id, 'Поездка началась'), 'primary');
  const cancel = button('Отменить', () => transition('cancelRental', rental.id, 'Бронирование отменено'));
  if (active) actions.append(button(
    'Завершить поездку', () => transition('finishRental', rental.id, 'Поездка завершена'), 'primary'
  ));
  else actions.append(start, cancel);
  liveRental = {rental, article, timer: field('clock'), progress, start, cancel,
    cost: field('cost'), minutes: field('minutes')};
  return article;
}
function renderCompletedTrip(rental) {
  const article = $('completed-trip-template').content.firstElementChild.cloneNode(true);
  const field = name => article.querySelector('[data-receipt="' + name + '"]');
  field('model').textContent = rental.model;
  field('minutes').textContent = rental.minutes + ' мин';
  field('rate').textContent = rubles.format(rental.rate) + ' ₽ / мин';
  field('cost').textContent = rubles.format(rental.cost) + ' ₽';
  const end = field('date');
  end.hidden = !rental.endedAt;
  if (rental.endedAt) {
    end.dateTime = rental.endedAt;
    end.textContent = dateTime.format(new Date(rental.endedAt));
  }
  const photo = article.querySelector('.receipt-photo');
  const source = vehicleArt.get(rental.vehicleId);
  if (source) {
    const img = photo.querySelector('img');
    img.src = source;
    img.addEventListener('error', () => { photo.hidden = true; }, {once: true});
  } else photo.hidden = true;
  return article;
}
function renderRentals(rentals) {
  liveRental = undefined;
  if (!state.user) {
    const box = empty('Войдите, чтобы просмотреть свои поездки. ');
    box.append(button('Войти', () => openAuth()));
    $('rentals').replaceChildren(box);
    return;
  }
  if (!rentals.length) {
    $('rentals').replaceChildren(empty('У вас пока нет поездок.'));
    return;
  }
  const ongoing = rentals.find(r => r.status === 'RESERVED' || r.status === 'ACTIVE');
  const history = rentals.filter(r => r !== ongoing).map(r => {
    if (r.status === 'COMPLETED' && r.cost != null && r.minutes != null) return renderCompletedTrip(r);
    const trip = document.createElement('article');
    trip.className = 'trip';
    const main = document.createElement('div');
    main.className = 'trip-main';
    const source = vehicleArt.get(r.vehicleId);
    if (source) {
      const art = document.createElement('img');
      art.className = 'trip-thumbnail';
      art.alt = '';
      art.loading = 'lazy';
      art.src = source;
      art.addEventListener('error', () => art.remove(), {once: true});
      main.append(art);
    }
    const details = document.createElement('div');
    const title = document.createElement('h3');
    title.textContent = r.model;
    const desc = document.createElement('p');
    const parts = [labels[r.status]];
    if (r.endedAt) parts.push(dateTime.format(new Date(r.endedAt)));
    desc.textContent = parts.join(' · ');
    details.append(title, desc);
    main.append(details);
    trip.append(main);
    return trip;
  });
  if (ongoing && history.length) {
    const heading = document.createElement('h3');
    heading.className = 'trip-history-title';
    heading.textContent = 'История поездок';
    history.unshift(heading);
  }
  if (ongoing) history.unshift(renderLiveRental(ongoing));
  $('rentals').replaceChildren(...history);
}
async function refresh() {
  const version = ++refreshVersion;
  try {
    const catalog = request(`query{serverTime vehicles{
      id model category plate location fuel rate available
      position{latitude longitude} specs{body engine horsepower transmission drive seats}
    }}`).then(data => ({...data, receivedAt: performance.now()}));
    const trips = state.user ? request('query { rentals { ' + fields + ' } }') : Promise.resolve({rentals:[]});
    const [{vehicles, serverTime, receivedAt}, {rentals}] = await Promise.all([catalog, trips]);
    if (version !== refreshVersion) return;
    serverClock = {time: Date.parse(serverTime), receivedAt};
    const fleetKey = JSON.stringify(vehicles);
    const catalogKey = JSON.stringify([state.category, $('available').checked, fleetKey]);
    const rentalsKey = JSON.stringify([state.user?.id, rentals]);
    if (catalogKey !== catalogSnapshot) {
      renderVehicles(vehicles);
      catalogSnapshot = catalogKey;
    }
    if (fleetKey !== fleetSnapshot) {
      fleet = vehicles;
      fleetSnapshot = fleetKey;
      renderFleetMap();
    }
    if (rentalsKey !== rentalsSnapshot) {
      renderRentals(rentals);
      rentalsSnapshot = rentalsKey;
    }
    updateTripClock();
  } catch (error) {
    if (version !== refreshVersion) return;
    if (error.code === 'UNAUTHENTICATED') {
      showSession(null);
      notice('Сессия истекла. Войдите снова.', true);
      await refresh();
    } else notice(error.message, true);
  }
}
async function mutate(query, variables, message) {
  if (mutating) return false;
  mutating = true;
  try {
    await request(query, variables);
    notice(message);
    return true;
  } catch (error) {
    notice(error.message, true);
    return false;
  } finally {
    await refresh();
    mutating = false;
  }
}
async function reserveVehicle(id) {
  const ok = await mutate('mutation($id:ID!){ reserve(vehicleId:$id){id} }', {id}, 'Автомобиль забронирован');
  if (ok) $('trips').scrollIntoView();
}
function transition(action, id, message) {
  return mutate('mutation($id:ID!){ ' + action + '(id:$id){id} }', {id}, message);
}
function setMode(register) {
  state.register = register;
  $('dialog-title').textContent = register ? 'Регистрация' : 'Вход';
  $('name-row').hidden = !register;
  const form = $('auth-form');
  form.elements.name.required = register;
  form.elements.password.autocomplete = register ? 'new-password' : 'current-password';
  $('auth-submit').textContent = register ? 'Зарегистрироваться' : 'Войти';
  $('mode').textContent = register ? 'У меня есть аккаунт' : 'Создать аккаунт';
  $('auth-error').textContent = '';
}
function openAuth(vehicleId = null) {
  state.pendingVehicle = vehicleId;
  setMode(false);
  $('auth').showModal();
}
$('close').onclick = () => $('auth').close();
$('vehicle-close').onclick = () => $('vehicle-dialog').close();
$('vehicle-dialog').addEventListener('close', event => {
  if (event.currentTarget.open) return;
  closeVehicleMap?.();
  closeVehicleMap = undefined;
});
$('mode').onclick = () => setMode(!state.register);
$('available').onchange = refresh;
$('fleet-map-reset').onclick = () => fleetMap?.fit();
const fleetObserver = new IntersectionObserver(entries => {
  if (!entries.some(entry => entry.isIntersecting)) return;
  fleetVisible = true;
  fleetObserver.disconnect();
  renderFleetMap();
});
fleetObserver.observe($('fleet-map'));
const categories = [...document.querySelectorAll('[data-category]')];
for (const category of categories) {
  category.onclick = () => {
    state.category = category.dataset.category;
    for (const control of categories) control.setAttribute('aria-pressed', String(control === category));
    refresh();
  };
}
$('account').onclick = async () => {
  if (!state.user) return openAuth();
  try {
    await request('mutation{logout}');
    showSession(null);
    notice('Вы вышли из аккаунта');
    await refresh();
  } catch (error) { notice(error.message, true); }
};
$('auth-form').onsubmit = async event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.currentTarget));
  const register = state.register;
  const nameArgument = register ? ', $name:String!' : '';
  const nameField = register ? ',name:$name' : '';
  const action = register ? 'register' : 'login';
  $('auth-submit').disabled = true;
  try {
    const data = await request('mutation($email:String!,$password:String!' + nameArgument + '){' +
      action + '(email:$email,password:$password' + nameField + '){token user{id name email}}}', values);
    showSession(data[action]);
    $('auth').close();
    $('auth-form').reset();
    notice('Вы вошли как ' + state.user.name);
    if (state.pendingVehicle) await reserveVehicle(state.pendingVehicle);
    else await refresh();
  } catch (error) { $('auth-error').textContent = error.message; }
  finally { $('auth-submit').disabled = false; }
};
if (state.token) {
  try {
    const {me} = await request('query{me{id name email}}');
    showSession({user:me,token:state.token});
  } catch (error) {
    if (error.code === 'UNAUTHENTICATED') showSession(null);
    else notice(error.message, true);
  }
}
await refresh();
setInterval(updateTripClock, 1000);
setInterval(refresh, 15000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
