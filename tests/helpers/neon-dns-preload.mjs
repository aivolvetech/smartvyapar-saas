import dns from 'node:dns';

dns.setDefaultResultOrder('ipv4first');
const originalLookup = dns.lookup.bind(dns);
const resolver = new dns.Resolver();
resolver.setServers(['1.1.1.1', '8.8.8.8']);

dns.lookup = function lookupWithNeonFallback(hostname, options, callback) {
  let opts = options;
  let cb = callback;
  if (typeof opts === 'function') {
    cb = opts;
    opts = {};
  }
  return originalLookup(hostname, opts, (err, address, family) => {
    if (!err || typeof hostname !== 'string' || !hostname.endsWith('.neon.tech')) {
      return cb(err, address, family);
    }
    resolver.resolve4(hostname, (resErr, addresses) => {
      if (resErr || !addresses || addresses.length === 0) {
        return cb(err, address, family);
      }
      if (opts && typeof opts === 'object' && opts.all) {
        return cb(
          null,
          addresses.map((ip) => ({ address: ip, family: 4 }))
        );
      }
      return cb(null, addresses[Math.floor(Math.random() * addresses.length)], 4);
    });
  });
};
