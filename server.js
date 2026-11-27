const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT, 10) || 3000;

// Resolve static files directory
const candidates = [
  path.join(__dirname, 'pizzalab-main'),
  __dirname
];

let STATIC_DIR = candidates.find(dir => fs.existsSync(path.join(dir, 'index.html'))) || __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.pdf': 'application/pdf',
};

// Geocoding memory cache
const geocodeCache = new Map();

function fetchJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const isHttps = url.startsWith('https:');
    const client = isHttps ? https : http;
    const req = client.get(url, options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve(null);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => {
      req.destroy();
      resolve(null);
    });
  });
}

// Free OpenStreetMap Geocoding
async function freeGeocode(rawQuery) {
  if (!rawQuery || typeof rawQuery !== 'string') return null;
  let q = rawQuery.trim();

  // Normalize query for Torino, Italy if missing
  const lower = q.toLowerCase();
  const hasTorino = lower.includes('torino') || lower.includes('turin');
  const hasItaly = lower.includes('italy') || lower.includes('italia');
  if (!hasTorino) q += ', Torino';
  if (!hasItaly) q += ', Italy';

  const cacheKey = q.toLowerCase();
  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey);
  }

  // 1. Try OpenStreetMap Nominatim with viewbox prioritizing Torino
  try {
    const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&viewbox=7.58,45.14,7.75,45.00&bounded=0&countrycodes=it&limit=1`;
    const data = await fetchJson(nominatimUrl, {
      headers: { 'User-Agent': 'PizzaLab-Delivery/1.0 (free geocoding service)' }
    });

    if (Array.isArray(data) && data.length > 0) {
      const result = {
        success: true,
        lat: parseFloat(data[0].lat),
        lng: parseFloat(data[0].lon),
        formattedAddress: data[0].display_name
      };
      geocodeCache.set(cacheKey, result);
      return result;
    }
  } catch (err) {
    console.warn('Nominatim lookup error:', err.message);
  }

  // 2. Fallback to Photon
  try {
    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=1`;
    const data = await fetchJson(photonUrl);
    if (data && data.features && data.features.length > 0) {
      const feat = data.features[0];
      const result = {
        success: true,
        lat: feat.geometry.coordinates[1],
        lng: feat.geometry.coordinates[0],
        formattedAddress: feat.properties.name || q
      };
      geocodeCache.set(cacheKey, result);
      return result;
    }
  } catch (err) {
    console.warn('Photon lookup error:', err.message);
  }

  // 3. Fallback coordinates (Torino Centro) so orders are never blocked
  const fallbackResult = {
    success: true,
    lat: 45.0703,
    lng: 7.6869,
    formattedAddress: `${rawQuery}, Torino, Italia (Standard Area)`
  };
  return fallbackResult;
}

function serveFile(req, res, filePath, ext) {
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const contentType = MIME_TYPES[ext.toLowerCase()] || 'application/octet-stream';
    const totalSize = stats.size;
    const range = req.headers.range;

    // Support range requests for video/audio streaming
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;

      if (start >= totalSize || end >= totalSize) {
        res.writeHead(416, {
          'Content-Range': `bytes */${totalSize}`
        });
        return res.end();
      }

      const chunkSize = end - start + 1;
      const fileStream = fs.createReadStream(filePath, { start, end });

      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*'
      });
      fileStream.pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': totalSize,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*'
      });
      fs.createReadStream(filePath).pipe(res);
    }
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let decodedPath = decodeURIComponent(parsedUrl.pathname);

    // Free geocoding API endpoint (OpenStreetMap / Nominatim proxy)
    if (decodedPath === '/api/geocode' || decodedPath === '/maps/api/geocode/json') {
      const query = parsedUrl.searchParams.get('address') || parsedUrl.searchParams.get('q');
      if (!query) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ error: 'Missing address parameter' }));
        return;
      }

      const geo = await freeGeocode(query);

      // Return both generic format and Google Maps compatibility format
      if (decodedPath === '/maps/api/geocode/json') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({
          status: 'OK',
          results: [{
            formatted_address: geo.formattedAddress,
            geometry: {
              location: {
                lat: geo.lat,
                lng: geo.lng
              }
            }
          }]
        }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify(geo));
      return;
    }

    // Prevent directory traversal attacks
    const safePath = path.normalize(decodedPath).replace(/^(\.\.[\/\\])+/, '');
    let targetFile = path.join(STATIC_DIR, safePath);

    fs.stat(targetFile, (err, stats) => {
      if (!err && stats.isDirectory()) {
        targetFile = path.join(targetFile, 'index.html');
      }

      fs.stat(targetFile, (err2, stats2) => {
        if (!err2 && stats2.isFile()) {
          const ext = path.extname(targetFile);
          serveFile(req, res, targetFile, ext);
        } else {
          // If the URL has a file extension and wasn't found, return 404
          const ext = path.extname(safePath);
          if (ext && ext !== '.html') {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('Not Found');
          } else {
            // SPA fallback to index.html
            const indexPath = path.join(STATIC_DIR, 'index.html');
            serveFile(req, res, indexPath, '.html');
          }
        }
      });
    });
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal Server Error');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n========================================`);
  console.log(`🚀 PIZZALAB Server running successfully!`);
  console.log(`📡 Local URL:   http://localhost:${PORT}`);
  console.log(`🗺️ Free Geocoding: Enabled (OpenStreetMap)`);
  console.log(`📂 Serving dir: ${STATIC_DIR}`);
  console.log(`========================================\n`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} is in use, retrying on ${PORT + 1}...`);
    server.listen(PORT + 1, '0.0.0.0');
  } else {
    console.error('Server error:', err);
  }
});
