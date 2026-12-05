import { gatewayApp } from './gateway.js';
import { identityApp } from './identity.js';
import { rentalApp } from './rental.js';
import { listen } from './shared.js';

if (!process.env.INTERNAL_KEY || process.env.INTERNAL_KEY.length < 32) {
  throw new Error('INTERNAL_KEY must contain at least 32 characters');
}
switch (process.argv[2]) {
  case 'identity': await listen(await identityApp(), 3101, '0.0.0.0'); break;
  case 'rental': await listen(await rentalApp(), 3102, '0.0.0.0'); break;
  case 'gateway': await listen(gatewayApp(), 8080, '0.0.0.0'); break;
  default: throw new Error('Choose a service: identity, rental or gateway');
}
