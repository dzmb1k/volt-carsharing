function createMap(container, setStatus, errorMessage) {
  const {L} = globalThis;
  if (!L) {
    setStatus(errorMessage);
    return;
  }
  const map = L.map(container, {scrollWheelZoom: false});
  map.attributionControl.setPrefix(false);
  map.zoomControl.setPosition('topright');
  setStatus('Загружаем карту…');
  let hasTile = false;
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  });
  tiles.on('tileload', () => {
    hasTile = true;
    setStatus('');
  });
  tiles.on('load', () => {
    if (!hasTile) setStatus(errorMessage);
  });
  tiles.addTo(map);
  return map;
}

export function mountVehicleMap(container, position, model, setStatus) {
  const map = createMap(container, setStatus, 'Карта недоступна. Координаты доступны ниже.');
  if (!map) return;
  const {L} = globalThis;
  const point = [position.latitude, position.longitude];
  const icon = L.divIcon({
    className: 'volt-map-marker',
    html: '<img src="/assets/volt.svg" alt="" width="31" height="31">',
    iconSize: [42, 44],
    iconAnchor: [21, 43]
  });
  map.setView(point, 16);
  L.marker(point, {icon, title: model, alt: model}).addTo(map);
  const layout = requestAnimationFrame(() => map.invalidateSize());
  return () => {
    cancelAnimationFrame(layout);
    map.remove();
  };
}

function fleetIcon(available) {
  return globalThis.L.divIcon({
    className: 'volt-fleet-marker ' + (available ? 'fleet-free' : 'fleet-busy'),
    html: available ? '<span aria-hidden="true">✓</span>' : '<span aria-hidden="true">–</span>',
    iconSize: [33, 38],
    iconAnchor: [16, 36],
    popupAnchor: [0, -31]
  });
}

function fleetPopup(vehicle, selectVehicle) {
  const popup = document.createElement('div');
  popup.className = 'fleet-popup';
  const name = document.createElement('strong');
  name.textContent = vehicle.model;
  const location = document.createElement('p');
  location.textContent = vehicle.location;
  const status = document.createElement('p');
  status.className = vehicle.available ? 'popup-free' : 'popup-busy';
  status.textContent = (vehicle.available ? 'Свободен' : 'Занят') + ' · ' + vehicle.rate + ' ₽ / мин';
  const details = document.createElement('button');
  details.type = 'button';
  details.textContent = 'Подробнее';
  details.onclick = () => selectVehicle(vehicle);
  popup.append(name, location, status, details);
  return popup;
}

export function mountFleetMap(container, setStatus, selectVehicle) {
  const map = createMap(container, setStatus, 'Подложка карты недоступна. Точки автомобилей можно открыть в автопарке.');
  if (!map) return;
  const {L} = globalThis;
  const markers = new Map();
  function fit() {
    const points = [...markers.values()].map(({marker}) => marker.getLatLng());
    if (!points.length) return;
    map.invalidateSize();
    map.fitBounds(points, {padding: [32, 32], maxZoom: 15, animate: false});
  }
  function update(vehicles) {
    const isFirst = markers.size === 0;
    const retained = new Set(vehicles.map(vehicle => vehicle.id));
    for (const [id, entry] of markers) {
      if (retained.has(id)) continue;
      entry.marker.remove();
      markers.delete(id);
    }
    for (const vehicle of vehicles) {
      const {id, position, available} = vehicle;
      const point = [position.latitude, position.longitude];
      const label = vehicle.model + ' · ' + (available ? 'Свободен' : 'Занят');
      const existing = markers.get(id);
      if (existing) {
        const {marker} = existing;
        if (!marker.getLatLng().equals(point)) marker.setLatLng(point);
        if (existing.available !== available) marker.setIcon(fleetIcon(available));
        marker.getElement()?.setAttribute('aria-label', label);
        marker.setPopupContent(fleetPopup(vehicle, selectVehicle));
        existing.available = available;
      } else {
        const marker = L.marker(point, {icon: fleetIcon(available), alt: label});
        marker.on('add', () => marker.getElement()?.setAttribute('aria-label', label));
        marker.bindPopup(fleetPopup(vehicle, selectVehicle)).addTo(map);
        markers.set(id, {marker, available});
      }
    }
    if (isFirst) fit();
  }
  return {update, fit};
}
