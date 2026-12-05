import { randomUUID } from 'node:crypto';
import { AppError, duplicate, handleErrors, internal, mongo, readiness, service } from './shared.js';

type Status = 'RESERVED' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED' | 'COMPLETED';
interface Position { latitude: number; longitude: number }
interface VehicleSpecs {
  body: string; engine: string; horsepower: number; transmission: string; drive: string; seats: number;
}
interface Vehicle {
  _id: string; model: string; category: string; plate: string;
  location: string; fuel: number; rate: number;
  specs: VehicleSpecs; position: Position;
  heldForDemo?: boolean;
}
interface Rental {
  _id: string; userId: string; vehicleId: string; model: string; rate: number;
  status: Status; open: boolean; createdAt: Date; expiresAt: Date;
  startedAt?: Date; endedAt?: Date; minutes?: number; cost?: number;
}
const sample: Vehicle[] = [
  {
    _id: 'polo', model: 'Volkswagen Polo', category: 'Эконом', plate: 'А 248 МС 77',
    location: 'м. Сокол', fuel: 82, rate: 9, position: {latitude: 55.80498, longitude: 37.51489},
    specs: {body: 'Лифтбек', engine: '1,6 л · бензин', horsepower: 110, transmission: '6-ступ. автомат', drive: 'Передний', seats: 5}
  },
  {
    _id: 'rio', model: 'Kia Rio X', category: 'Эконом', plate: 'К 764 РА 77',
    location: 'м. Динамо', fuel: 67, rate: 10, position: {latitude: 55.78971, longitude: 37.55816},
    specs: {body: 'Хетчбэк', engine: '1,6 л · бензин', horsepower: 123, transmission: '6-ступ. автомат', drive: 'Передний', seats: 5}
  },
  {
    _id: 'haval', model: 'Haval Jolion', category: 'Комфорт', plate: 'М 315 ЕК 97',
    location: 'м. Аэропорт', fuel: 91, rate: 14, position: {latitude: 55.80024, longitude: 37.53241},
    specs: {body: 'Кроссовер', engine: '1,5 л · турбо', horsepower: 143, transmission: '7-ступ. робот', drive: 'Передний', seats: 5}
  },
  {
    _id: 'geely', model: 'Geely Coolray', category: 'Комфорт', plate: 'Т 482 ОМ 99',
    location: 'м. Войковская', fuel: 73, rate: 15, position: {latitude: 55.81902, longitude: 37.49785},
    specs: {body: 'Кроссовер', engine: '1,5 л · турбо', horsepower: 147, transmission: '7-ступ. робот', drive: 'Передний', seats: 5}
  },
  {
    _id: 'bmw-740i', model: 'BMW 740i', category: 'Люкс', plate: 'В 740 ОЛ 77',
    location: 'м. Деловой центр', fuel: 88, rate: 28, position: {latitude: 55.74918, longitude: 37.53974},
    specs: {body: 'Седан', engine: '3,0 л · турбо', horsepower: 381, transmission: '8-ступ. автомат', drive: 'Задний', seats: 5}
  },
  {
    _id: 'mercedes-s500', model: 'Mercedes-Benz S 500', category: 'Люкс', plate: 'С 500 ВТ 77',
    location: 'м. Парк культуры', fuel: 94, rate: 32, position: {latitude: 55.73563, longitude: 37.59420},
    specs: {body: 'Седан', engine: '3,0 л · турбо', horsepower: 435, transmission: '9-ступ. автомат', drive: 'Полный', seats: 5}
  },
  {
    _id: 'logan', model: 'Renault Logan', category: 'Эконом', plate: 'Р 216 АЕ 77',
    location: 'м. Тверская', fuel: 61, rate: 8, heldForDemo: true,
    position: {latitude: 55.76568, longitude: 37.60521},
    specs: {body: 'Седан', engine: '1,6 л · бензин', horsepower: 102, transmission: '4-ступ. автомат', drive: 'Передний', seats: 5}
  },
  {
    _id: 'camry', model: 'Toyota Camry', category: 'Комфорт', plate: 'Т 583 КМ 77',
    location: 'м. Киевская', fuel: 76, rate: 17, heldForDemo: true,
    position: {latitude: 55.74472, longitude: 37.56676},
    specs: {body: 'Седан', engine: '2,5 л · бензин', horsepower: 200, transmission: '8-ступ. автомат', drive: 'Передний', seats: 5}
  },
  {
    _id: 'audi-a8', model: 'Audi A8 L', category: 'Люкс', plate: 'А 808 МВ 77',
    location: 'м. Чистые пруды', fuel: 87, rate: 34, heldForDemo: true,
    position: {latitude: 55.76593, longitude: 37.63893},
    specs: {body: 'Седан', engine: '3,0 л · турбо', horsepower: 340, transmission: '8-ступ. автомат', drive: 'Полный', seats: 5}
  }
];
const rentalView = ({_id, vehicleId, model, status, rate, expiresAt, startedAt, endedAt, minutes, cost}: Rental) =>
  ({id: _id, vehicleId, model, status, rate, expiresAt: expiresAt.toISOString(),
    startedAt: startedAt?.toISOString(), endedAt: endedAt?.toISOString(), minutes, cost});
const conflict = () => new AppError(409, 'CONFLICT', 'Машина занята, у вас есть открытая аренда или статус уже изменился');

export async function rentalApp() {
  const client = await mongo().connect();
  const db = client.db('carsharing_rental');
  const vehicles = db.collection<Vehicle>('vehicles');
  const rentals = db.collection<Rental>('rentals');
  // Both constraints are enforced by MongoDB, including across service replicas.
  await rentals.createIndex({vehicleId: 1}, {unique: true, partialFilterExpression: {open: true}});
  await rentals.createIndex({userId: 1}, {unique: true, partialFilterExpression: {open: true}});
  await rentals.createIndex({status: 1, expiresAt: 1});
  await rentals.createIndex({userId: 1, createdAt: -1});
  await vehicles.bulkWrite(sample.flatMap(vehicle => {
    const {_id, specs, position} = vehicle;
    return [
      {updateOne: {filter: {_id}, update: {$setOnInsert: vehicle}, upsert: true}},
      {updateOne: {filter: {_id, specs: {$exists: false}}, update: {$set: {specs}}}},
      {updateOne: {filter: {_id, position: {$exists: false}}, update: {$set: {position}}}}
    ];
  }));

  const expire = (now: Date) => rentals.updateMany(
    {status: 'RESERVED', expiresAt: {$lte: now}},
    {$set: {status: 'EXPIRED', open: false, endedAt: now}}
  );
  const app = service();
  app.get('/health/ready', readiness(client));
  app.use('/internal', internal);
  app.get('/internal/vehicles', async (req, res) => {
    await expire(new Date());
    const [catalog, busy] = await Promise.all([
      vehicles.find().sort({rate: 1}).toArray(), rentals.distinct('vehicleId', {open: true})
    ]);
    const result = catalog.map(({_id, heldForDemo, ...fields}) =>
      ({id: _id, ...fields, available: !heldForDemo && !busy.includes(_id)}));
    res.json(req.query.available === 'true' ? result.filter(v => v.available) : result);
  });
  app.use('/internal', (req, _, next) => {
    if (!req.get('x-user-id')) return next(new AppError(401, 'UNAUTHENTICATED', 'Войдите в аккаунт'));
    next();
  });
  app.get('/internal/rentals', async (req, res) => {
    await expire(new Date());
    const list = await rentals.find({userId: req.get('x-user-id')!}).sort({createdAt: -1}).limit(100).toArray();
    res.json(list.map(rentalView));
  });
  app.post('/internal/rentals', async (req, res) => {
    const now = new Date();
    await expire(now);
    const vehicleId = req.body?.vehicleId;
    if (typeof vehicleId !== 'string') throw new AppError(400, 'BAD_INPUT', 'Укажите автомобиль');
    const vehicle = await vehicles.findOne({_id: vehicleId});
    if (!vehicle) throw new AppError(404, 'NOT_FOUND', 'Автомобиль не найден');
    if (vehicle.heldForDemo) throw conflict();
    const rental: Rental = {_id: randomUUID(), userId: req.get('x-user-id')!, vehicleId,
      model: vehicle.model, rate: vehicle.rate, status: 'RESERVED', open: true,
      createdAt: now, expiresAt: new Date(now.getTime() + 15 * 60 * 1000)};
    try {
      await rentals.insertOne(rental);
    } catch (error) {
      if (duplicate(error)) throw conflict();
      throw error;
    }
    res.json(rentalView(rental));
  });

  app.post('/internal/rentals/:id/:action', async (req, res) => {
    const now = new Date();
    await expire(now);
    const owner = {_id: req.params.id, userId: req.get('x-user-id')!};
    const current = await rentals.findOne(owner);
    if (!current) throw new AppError(404, 'NOT_FOUND', 'Аренда не найдена');
    const reserved = {...owner, status: 'RESERVED' as const, expiresAt: {$gt: now}};
    let result: Rental | null;
    switch (req.params.action) {
      case 'start':
        result = await rentals.findOneAndUpdate(reserved,
          {$set: {status: 'ACTIVE', startedAt: now}}, {returnDocument: 'after'});
        break;
      case 'cancel':
        result = await rentals.findOneAndUpdate(reserved,
          {$set: {status: 'CANCELLED', open: false, endedAt: now}}, {returnDocument: 'after'});
        break;
      case 'finish': {
        if (!current.startedAt) throw conflict();
        const minutes = Math.max(1, Math.ceil((now.getTime() - current.startedAt.getTime()) / 60_000));
        result = await rentals.findOneAndUpdate({...owner, status: 'ACTIVE'},
          {$set: {status: 'COMPLETED', open: false, endedAt: now, minutes, cost: minutes * current.rate}},
          {returnDocument: 'after'});
        break;
      }
      default: throw new AppError(404, 'NOT_FOUND', 'Операция не найдена');
    }
    if (!result) throw conflict();
    res.json(rentalView(result));
  });

  handleErrors(app);
  return app;
}
