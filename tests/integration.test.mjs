import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:8080';
async function gql(query, variables = {}, token) {
  const headers = {'Content-Type': 'application/json'};
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(base + '/graphql', {method:'POST', headers,
    body:JSON.stringify({query, variables}), signal:AbortSignal.timeout(6000)});
  assert.equal(response.status, 200);
  return response.json();
}
const register = 'mutation($email:String!){register(name:"Тестовый водитель",email:$email,password:"Stand-2026!"){token user{id}}}';
const login = 'mutation($email:String!){login(email:$email,password:"Stand-2026!"){token user{id}}}';
const reserve = 'mutation($id:ID!){reserve(vehicleId:$id){id status rate expiresAt}}';
const start = 'mutation($id:ID!){startRental(id:$id){status}}';
const finish = 'mutation($id:ID!){finishRental(id:$id){status cost rate minutes}}';
const cancel = 'mutation($id:ID!){cancelRental(id:$id){status}}';
const catalog = 'query{vehicles(availableOnly:true){id}}';
const errorCode = result => result.errors?.[0]?.extensions?.code;

test('Готовность, главная страница и сценарий аренды через публичный API', async () => {
  const ready = await fetch(base + '/health/ready');
  assert.equal(ready.status, 200);
  assert.match(await (await fetch(base)).text(), /<title>Volt — каршеринг в Москве<\/title>/);
  const fleet = (await gql('query { vehicles { id category available position { latitude longitude } specs { horsepower seats } } }')).data.vehicles;
  assert.equal(fleet.find(vehicle => vehicle.id === 'bmw-740i')?.category, 'Люкс');
  assert.equal(fleet.find(vehicle => vehicle.id === 'mercedes-s500')?.category, 'Люкс');
  const parkedForDemo = ['logan', 'camry', 'audi-a8'];
  const demo = ['polo', 'rio', 'haval', 'geely', 'bmw-740i', 'mercedes-s500', ...parkedForDemo].map(id =>
    fleet.find(vehicle => vehicle.id === id));
  assert.ok(demo.every(vehicle => vehicle?.specs?.horsepower > 0 && vehicle.specs.seats === 5));
  assert.ok(demo.every(({position}) => position?.latitude > 55.7 && position.latitude < 55.9 &&
    position.longitude > 37.4 && position.longitude < 37.7));
  assert.equal(new Set(demo.map(({position}) => JSON.stringify(position))).size, demo.length);

  const firstEmail = randomUUID() + '@example.test';
  const secondEmail = randomUUID() + '@example.test';
  const first = (await gql(register, {email:firstEmail})).data.register;
  const second = (await gql(register, {email:secondEmail})).data.register;
  assert.equal(errorCode(await gql(register, {email:firstEmail})), 'EMAIL_EXISTS');
  const loggedIn = (await gql(login, {email:firstEmail})).data.login;
  assert.equal(loggedIn.user.id, first.user.id);
  assert.notEqual(loggedIn.token, first.token);
  assert.equal(errorCode(await gql('query{rentals{id}}')), 'UNAUTHENTICATED');

  const [car, otherCar] = (await gql(catalog)).data.vehicles;
  assert.ok(car && otherCar, 'Для проверки нужны два свободных автомобиля');
  for (const id of parkedForDemo) {
    assert.equal(fleet.find(vehicle => vehicle.id === id)?.available, false);
    assert.equal(errorCode(await gql(reserve, {id}, loggedIn.token)), 'CONFLICT');
  }
  assert.ok(!(await gql(catalog)).data.vehicles.some(vehicle => parkedForDemo.includes(vehicle.id)));
  const participants = [loggedIn, second];
  const competing = await Promise.all(participants.map(u => gql(reserve, {id:car.id}, u.token)));
  const winnerIndex = competing.findIndex(result => result.data?.reserve);
  assert.ok(winnerIndex >= 0);
  assert.equal(errorCode(competing[1 - winnerIndex]), 'CONFLICT');
  const winner = participants[winnerIndex];
  const other = participants[1 - winnerIndex];
  const id = competing[winnerIndex].data.reserve.id;
  assert.equal(competing[winnerIndex].data.reserve.status, 'RESERVED');
  assert.ok(Date.parse(competing[winnerIndex].data.reserve.expiresAt) > Date.now());
  assert.equal(errorCode(await gql(reserve, {id:otherCar.id}, winner.token)), 'CONFLICT');
  assert.equal(errorCode(await gql(start, {id}, other.token)), 'NOT_FOUND');
  assert.ok(!(await gql(catalog)).data.vehicles.some(v => v.id === car.id));
  assert.equal((await gql(start, {id}, winner.token)).data.startRental.status, 'ACTIVE');
  assert.equal(errorCode(await gql(cancel, {id}, winner.token)), 'CONFLICT');

  const closed = (await gql(finish, {id}, winner.token)).data.finishRental;
  assert.equal(closed.status, 'COMPLETED');
  assert.equal(closed.minutes, 1);
  assert.equal(closed.cost, closed.rate);
  assert.equal(errorCode(await gql(finish, {id}, winner.token)), 'CONFLICT');
  assert.ok((await gql(catalog)).data.vehicles.some(v => v.id === car.id));
  const history = (await gql('query{rentals{id status cost}}', {}, winner.token)).data.rentals;
  assert.deepEqual(history, [{id, status:'COMPLETED', cost:closed.cost}]);
  assert.deepEqual((await gql('query{rentals{id}}', {}, other.token)).data.rentals, []);
  const rebooked = (await gql(reserve, {id:car.id}, other.token)).data.reserve;
  assert.equal((await gql(cancel, {id:rebooked.id}, other.token)).data.cancelRental.status, 'CANCELLED');
  assert.ok((await gql(catalog)).data.vehicles.some(v => v.id === car.id));
  assert.equal((await gql('mutation{logout}', {}, winner.token)).data.logout, true);
  assert.equal(errorCode(await gql('query{me{id}}', {}, winner.token)), 'UNAUTHENTICATED');
});
