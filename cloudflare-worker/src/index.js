// PizzaLab Cloudflare Worker API
// Supabase-compatible REST (PostgREST), Storage (R2), RPC, and Auth adapter backed by D1 + R2.

const TABLE_ALIASES = {
  'base-del-pizze_types': 'base_del_pizze_types',
  'admin-uploads': 'uploads'
};

const ALLOWED_TABLES = new Set([
  'categories',
  'products',
  'settings',
  'site_content',
  'content_sections',
  'gallery_images',
  'orders',
  'order_items',
  'order_notifications',
  'satispay_qr_settings',
  'feature_types',
  'impasto_types',
  'aggiunti_types',
  'dolci_types',
  'base_del_pizze_types',
  'uploads',
  'category_sections',
  'table_creation_requests'
]);

const JSON_COLUMNS = new Set([
  'gallery', 'labels', 'ingredients', 'allergens',
  'value', 'metadata', 'custom_fields', 'extras', 'toppings'
]);

const BOOL_COLUMNS = new Set([
  'is_active', 'is_featured', 'is_vegetarian', 'is_vegan',
  'is_gluten_free', 'is_enabled', 'has_categories', 'has_price',
  'has_size', 'is_read'
]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, Prefer, Range, Accept, Accept-Profile, Content-Profile, x-client-info, x-supabase-api-version',
  'Access-Control-Expose-Headers': 'Content-Range, Range-Unit, x-total-count'
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

function safeIdent(name) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
    throw new Error(`Invalid identifier: ${name}`);
  }
  return `"${name}"`;
}

function resolveTable(raw) {
  const mapped = TABLE_ALIASES[raw] || raw;
  if (!ALLOWED_TABLES.has(mapped)) return null;
  return mapped;
}

function serializeValue(col, val) {
  if (val === undefined) return null;
  if (val === null) return null;
  if (BOOL_COLUMNS.has(col)) return val ? 1 : 0;
  if (JSON_COLUMNS.has(col)) {
    return typeof val === 'string' ? val : JSON.stringify(val);
  }
  if (typeof val === 'object') return JSON.stringify(val);
  if (typeof val === 'boolean') return val ? 1 : 0;
  return val;
}

function deserializeRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined) {
      out[k] = null;
    } else if (BOOL_COLUMNS.has(k)) {
      out[k] = v === 1 || v === true || v === '1' || v === 'true';
    } else if (JSON_COLUMNS.has(k) && typeof v === 'string') {
      try {
        out[k] = JSON.parse(v);
      } catch {
        out[k] = v;
      }
    } else {
      out[k] = v;
    }
  }
  return out;
}

function parseFilterParam(key, rawValue, conditions, params) {
  if (!rawValue || typeof rawValue !== 'string') return;

  if (key === 'or') {
    // e.g. or=(name.ilike.%pizza%,description.ilike.%pizza%)
    const inner = rawValue.replace(/^\(/, '').replace(/\)$/, '');
    const parts = inner.split(',');
    const orClauses = [];
    for (const part of parts) {
      const m = part.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\.(eq|neq|ilike|like|gt|gte|lt|lte|is)\.(.+)$/);
      if (!m) continue;
      const [, col, op, val] = m;
      const id = safeIdent(col);
      if (op === 'eq') {
        orClauses.push(`${id} = ?`);
        params.push(BOOL_COLUMNS.has(col) ? (val === 'true' || val === '1' ? 1 : 0) : val);
      } else if (op === 'neq') {
        orClauses.push(`${id} != ?`);
        params.push(val);
      } else if (op === 'ilike' || op === 'like') {
        orClauses.push(`LOWER(${id}) LIKE LOWER(?)`);
        params.push(val.replace(/\*/g, '%'));
      } else if (op === 'is') {
        if (val === 'null') orClauses.push(`${id} IS NULL`);
        else if (val === 'true') orClauses.push(`${id} = 1`);
        else if (val === 'false') orClauses.push(`${id} = 0`);
      }
    }
    if (orClauses.length > 0) conditions.push(`(${orClauses.join(' OR ')})`);
    return;
  }

  const col = safeIdent(key);
  let negated = false;
  let expr = rawValue;
  if (expr.startsWith('not.')) {
    negated = true;
    expr = expr.slice(4);
  }

  const dotIdx = expr.indexOf('.');
  if (dotIdx === -1) return;
  const op = expr.slice(0, dotIdx);
  const val = expr.slice(dotIdx + 1);

  const convertVal = (v) => {
    if (BOOL_COLUMNS.has(key)) return v === 'true' || v === '1' ? 1 : 0;
    return v;
  };

  let clause = null;
  switch (op) {
    case 'eq':
      clause = `${col} = ?`;
      params.push(convertVal(val));
      break;
    case 'neq':
      clause = `${col} != ?`;
      params.push(convertVal(val));
      break;
    case 'gt':
      clause = `${col} > ?`;
      params.push(val);
      break;
    case 'gte':
      clause = `${col} >= ?`;
      params.push(val);
      break;
    case 'lt':
      clause = `${col} < ?`;
      params.push(val);
      break;
    case 'lte':
      clause = `${col} <= ?`;
      params.push(val);
      break;
    case 'like':
      clause = `${col} LIKE ?`;
      params.push(val.replace(/\*/g, '%'));
      break;
    case 'ilike':
      clause = `LOWER(${col}) LIKE LOWER(?)`;
      params.push(val.replace(/\*/g, '%'));
      break;
    case 'is':
      if (val === 'null') clause = `${col} IS NULL`;
      else if (val === 'true') clause = `${col} = 1`;
      else if (val === 'false') clause = `${col} = 0`;
      break;
    case 'in': {
      const inner = val.replace(/^\(/, '').replace(/\)$/, '');
      const items = inner ? inner.split(',').map((s) => s.replace(/^"|"$/g, '')) : [];
      if (items.length === 0) {
        clause = '1 = 0';
      } else {
        clause = `${col} IN (${items.map(() => '?').join(', ')})`;
        for (const it of items) params.push(convertVal(it));
      }
      break;
    }
    default:
      break;
  }

  if (clause) {
    conditions.push(negated ? `NOT (${clause})` : clause);
  }
}

function buildWhere(searchParams) {
  const reserved = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);
  const conditions = [];
  const params = [];

  for (const [k, v] of searchParams.entries()) {
    if (reserved.has(k)) continue;
    parseFilterParam(k, v, conditions, params);
  }

  return {
    sql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params
  };
}

function buildOrder(orderParam) {
  if (!orderParam) return '';
  const parts = orderParam.split(',');
  const clauses = [];
  for (const p of parts) {
    const segs = p.trim().split('.');
    const col = segs[0];
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col)) continue;
    const dir = segs[1] === 'desc' ? 'DESC' : 'ASC';
    clauses.push(`${safeIdent(col)} ${dir}`);
  }
  return clauses.length ? `ORDER BY ${clauses.join(', ')}` : '';
}

function filterColumns(row, selectParam) {
  if (!selectParam || selectParam.trim() === '*' || selectParam.includes('(*')) {
    return row;
  }
  // Remove embedded join expressions when checking top-level keys
  const stripped = selectParam.replace(/[a-zA-Z_][a-zA-Z0-9_]*\s*\([^)]*\)/g, '');
  const fields = stripped.split(',').map((s) => s.trim()).filter(Boolean);
  if (fields.includes('*') || fields.length === 0) return row;

  const out = {};
  for (const f of fields) {
    const [src] = f.split(':');
    if (src in row) out[src] = row[src];
  }
  if ('categories' in row && selectParam.includes('categories(')) {
    out.categories = row.categories;
  }
  if ('products' in row && selectParam.includes('products(')) {
    out.products = row.products;
  }
  if ('order_items' in row && selectParam.includes('order_items')) {
    out.order_items = row.order_items;
  }
  return out;
}

async function getTableColumns(db, table) {
  const res = await db.prepare(`PRAGMA table_info(${safeIdent(table)})`).all();
  return new Set((res.results || []).map((r) => r.name));
}

async function attachJoins(db, table, rows, selectParam) {
  if (!selectParam || rows.length === 0) return rows;

  if (table === 'products' && /categories\s*\(/.test(selectParam)) {
    const catIds = [...new Set(rows.map((r) => r.category_id).filter(Boolean))];
    if (catIds.length === 0) {
      return rows.map((r) => ({ ...r, categories: null }));
    }
    const placeholders = catIds.map(() => '?').join(', ');
    const catRes = await db
      .prepare(`SELECT * FROM categories WHERE id IN (${placeholders})`)
      .bind(...catIds)
      .all();
    const catMap = new Map();
    for (const c of catRes.results || []) {
      catMap.set(c.id, deserializeRow(c));
    }
    return rows.map((r) => ({
      ...r,
      categories: r.category_id ? (catMap.get(r.category_id) || null) : null
    }));
  }

  if (table === 'order_items' && /products\s*\(/.test(selectParam)) {
    const prodIds = [...new Set(rows.map((r) => r.product_id).filter(Boolean))];
    if (prodIds.length === 0) {
      return rows.map((r) => ({ ...r, products: null }));
    }
    const placeholders = prodIds.map(() => '?').join(', ');
    const prodRes = await db
      .prepare(`SELECT * FROM products WHERE id IN (${placeholders})`)
      .bind(...prodIds)
      .all();
    const prodMap = new Map();
    for (const p of prodRes.results || []) {
      prodMap.set(p.id, deserializeRow(p));
    }
    return rows.map((r) => ({
      ...r,
      products: r.product_id ? (prodMap.get(r.product_id) || null) : null
    }));
  }

  if (table === 'orders' && /order_items\s*\(/.test(selectParam)) {
    const orderIds = [...new Set(rows.map((r) => r.id).filter(Boolean))];
    if (orderIds.length === 0) {
      return rows.map((r) => ({ ...r, order_items: [] }));
    }
    const placeholders = orderIds.map(() => '?').join(', ');
    const itemRes = await db
      .prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`)
      .bind(...orderIds)
      .all();
    let items = (itemRes.results || []).map(deserializeRow);

    if (/products\s*\(/.test(selectParam) && items.length > 0) {
      const prodIds = [...new Set(items.map((it) => it.product_id).filter(Boolean))];
      const prodMap = new Map();
      if (prodIds.length > 0) {
        const pPh = prodIds.map(() => '?').join(', ');
        const prodRes = await db
          .prepare(`SELECT * FROM products WHERE id IN (${pPh})`)
          .bind(...prodIds)
          .all();
        for (const p of prodRes.results || []) {
          prodMap.set(p.id, deserializeRow(p));
        }
      }
      items = items.map((it) => ({
        ...it,
        products: it.product_id ? (prodMap.get(it.product_id) || null) : null
      }));
    }

    const byOrder = new Map();
    for (const it of items) {
      if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
      byOrder.get(it.order_id).push(it);
    }
    return rows.map((r) => ({
      ...r,
      order_items: byOrder.get(r.id) || []
    }));
  }

  return rows;
}

async function handleRest(request, env, url) {
  const pathAfterRest = url.pathname.replace(/^\/rest\/v1\/?/, '');

  // Handle RPC endpoints
  if (pathAfterRest.startsWith('rpc/')) {
    const fnName = pathAfterRest.slice(4);
    if (fnName === 'delete_order_cascade') {
      const body = await request.json().catch(() => ({}));
      const orderId = body.order_id || body.p_order_id || body.id;
      if (orderId) {
        await env.DB.prepare('DELETE FROM order_items WHERE order_id = ?').bind(orderId).run();
        await env.DB.prepare('DELETE FROM order_notifications WHERE order_id = ?').bind(orderId).run();
        await env.DB.prepare('DELETE FROM orders WHERE id = ?').bind(orderId).run();
      }
      return jsonResponse({ success: true });
    }
    if (fnName === 'exec_sql') {
      return jsonResponse({ success: true, message: 'Schema is managed by Cloudflare D1.' });
    }
    return jsonResponse({ error: `RPC function ${fnName} not found` }, 404);
  }

  const rawTable = decodeURIComponent(pathAfterRest.split('/')[0]);
  const table = resolveTable(rawTable);
  if (!table) {
    return jsonResponse({ message: `Table '${rawTable}' not found`, code: 'PGRST205' }, 404);
  }

  const accept = request.headers.get('Accept') || '';
  const prefer = request.headers.get('Prefer') || '';
  const wantSingle = accept.includes('application/vnd.pgrst.object+json');
  const wantReturn = prefer.includes('return=representation');
  const wantUpsert = prefer.includes('resolution=merge-duplicates');
  const wantCount = prefer.includes('count=exact');

  const tableCols = await getTableColumns(env.DB, table);

  if (request.method === 'GET' || request.method === 'HEAD') {
    const selectParam = url.searchParams.get('select') || '*';
    const { sql: whereSql, params } = buildWhere(url.searchParams);
    const orderSql = buildOrder(url.searchParams.get('order'));
    const limitParam = parseInt(url.searchParams.get('limit') || '', 10);
    const offsetParam = parseInt(url.searchParams.get('offset') || '', 10);

    let limitSql = '';
    if (!Number.isNaN(limitParam) && limitParam >= 0) limitSql += ` LIMIT ${limitParam}`;
    if (!Number.isNaN(offsetParam) && offsetParam >= 0) limitSql += ` OFFSET ${offsetParam}`;

    const stmt = `SELECT * FROM ${safeIdent(table)} ${whereSql} ${orderSql}${limitSql}`;
    const res = await env.DB.prepare(stmt).bind(...params).all();
    let rows = (res.results || []).map(deserializeRow);

    rows = await attachJoins(env.DB, table, rows, selectParam);
    rows = rows.map((r) => filterColumns(r, selectParam));

    const extraHeaders = {};
    if (wantCount) {
      const countRes = await env.DB
        .prepare(`SELECT COUNT(*) as cnt FROM ${safeIdent(table)} ${whereSql}`)
        .bind(...params)
        .first();
      const total = countRes ? countRes.cnt : rows.length;
      const start = !Number.isNaN(offsetParam) ? offsetParam : 0;
      const end = rows.length ? start + rows.length - 1 : 0;
      extraHeaders['Content-Range'] = rows.length ? `${start}-${end}/${total}` : `*/${total}`;
    }

    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers: { ...CORS_HEADERS, ...extraHeaders } });
    }

    if (wantSingle) {
      if (rows.length === 0) {
        return jsonResponse(
          { code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: 'JSON object requested, multiple (or no) rows returned' },
          406
        );
      }
      return jsonResponse(rows[0], 200, extraHeaders);
    }

    return jsonResponse(rows, 200, extraHeaders);
  }

  if (request.method === 'POST') {
    const body = await request.json().catch(() => null);
    if (!body) return jsonResponse({ message: 'Invalid JSON body' }, 400);

    const items = Array.isArray(body) ? body : [body];
    const onConflict = url.searchParams.get('on_conflict');
    const inserted = [];

    for (const rawItem of items) {
      const item = { ...rawItem };
      if (tableCols.has('id') && !item.id) item.id = crypto.randomUUID();
      if (tableCols.has('created_at') && !item.created_at) item.created_at = new Date().toISOString();
      if (tableCols.has('updated_at') && !item.updated_at) item.updated_at = new Date().toISOString();

      const cols = Object.keys(item).filter((k) => tableCols.has(k));
      if (cols.length === 0) continue;

      const values = cols.map((k) => serializeValue(k, item[k]));
      const colList = cols.map(safeIdent).join(', ');
      const placeholders = cols.map(() => '?').join(', ');

      let sql;
      if (wantUpsert || onConflict) {
        const conflictCol = (onConflict || 'id').split(',')[0].trim();
        const updateCols = cols.filter((k) => k !== conflictCol);
        if (tableCols.has(conflictCol) && updateCols.length > 0) {
          const updateExpr = updateCols.map((k) => `${safeIdent(k)} = excluded.${safeIdent(k)}`).join(', ');
          sql = `INSERT INTO ${safeIdent(table)} (${colList}) VALUES (${placeholders}) ON CONFLICT(${safeIdent(conflictCol)}) DO UPDATE SET ${updateExpr}`;
        } else {
          sql = `INSERT OR REPLACE INTO ${safeIdent(table)} (${colList}) VALUES (${placeholders})`;
        }
      } else {
        sql = `INSERT INTO ${safeIdent(table)} (${colList}) VALUES (${placeholders})`;
      }

      await env.DB.prepare(sql).bind(...values).run();

      if (wantReturn || wantSingle) {
        const keyCol = onConflict && tableCols.has(onConflict.split(',')[0].trim())
          ? onConflict.split(',')[0].trim()
          : (tableCols.has('id') ? 'id' : cols[0]);
        const row = await env.DB
          .prepare(`SELECT * FROM ${safeIdent(table)} WHERE ${safeIdent(keyCol)} = ?`)
          .bind(serializeValue(keyCol, item[keyCol]))
          .first();
        if (row) inserted.push(deserializeRow(row));
      }
    }

    if (wantSingle) return jsonResponse(inserted[0] || null, 201);
    if (wantReturn) return jsonResponse(inserted, 201);
    return new Response(null, { status: 201, headers: CORS_HEADERS });
  }

  if (request.method === 'PATCH' || request.method === 'PUT') {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return jsonResponse({ message: 'Invalid JSON body' }, 400);

    const patch = { ...body };
    if (tableCols.has('updated_at') && !patch.updated_at) patch.updated_at = new Date().toISOString();

    const cols = Object.keys(patch).filter((k) => tableCols.has(k) && k !== 'id');
    if (cols.length === 0) return jsonResponse([], 200);

    const { sql: whereSql, params: whereParams } = buildWhere(url.searchParams);
    const setExpr = cols.map((k) => `${safeIdent(k)} = ?`).join(', ');
    const setParams = cols.map((k) => serializeValue(k, patch[k]));

    await env.DB
      .prepare(`UPDATE ${safeIdent(table)} SET ${setExpr} ${whereSql}`)
      .bind(...setParams, ...whereParams)
      .run();

    if (wantReturn || wantSingle) {
      const res = await env.DB
        .prepare(`SELECT * FROM ${safeIdent(table)} ${whereSql}`)
        .bind(...whereParams)
        .all();
      const rows = (res.results || []).map(deserializeRow);
      if (wantSingle) return jsonResponse(rows[0] || null, 200);
      return jsonResponse(rows, 200);
    }

    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (request.method === 'DELETE') {
    const { sql: whereSql, params } = buildWhere(url.searchParams);
    let deleted = [];
    if (wantReturn) {
      const res = await env.DB
        .prepare(`SELECT * FROM ${safeIdent(table)} ${whereSql}`)
        .bind(...params)
        .all();
      deleted = (res.results || []).map(deserializeRow);
    }
    await env.DB.prepare(`DELETE FROM ${safeIdent(table)} ${whereSql}`).bind(...params).run();
    if (wantReturn) return jsonResponse(deleted, 200);
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  return jsonResponse({ message: 'Method not allowed' }, 405);
}

async function handleStorage(request, env, url) {
  const path = url.pathname;

  // Serve public media object: /storage/v1/object/public/:bucket/:key
  if (path.startsWith('/storage/v1/object/public/') && (request.method === 'GET' || request.method === 'HEAD')) {
    const rest = path.slice('/storage/v1/object/public/'.length);
    const slashIdx = rest.indexOf('/');
    const key = slashIdx === -1 ? rest : rest.slice(slashIdx + 1);
    const object = await env.MEDIA.get(decodeURIComponent(key));
    if (!object) return new Response('Not found', { status: 404, headers: CORS_HEADERS });
    const headers = new Headers(CORS_HEADERS);
    object.writeHttpMetadata(headers);
    if (!headers.get('Content-Type')) headers.set('Content-Type', 'application/octet-stream');
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    return new Response(request.method === 'HEAD' ? null : object.body, { status: 200, headers });
  }

  // Upload object: POST/PUT /storage/v1/object/:bucket/:key
  if (path.startsWith('/storage/v1/object/') && (request.method === 'POST' || request.method === 'PUT')) {
    const rest = path.slice('/storage/v1/object/'.length);
    const slashIdx = rest.indexOf('/');
    const bucket = slashIdx === -1 ? 'uploads' : rest.slice(0, slashIdx);
    const key = slashIdx === -1 ? `${Date.now()}` : decodeURIComponent(rest.slice(slashIdx + 1));
    const contentType = request.headers.get('Content-Type') || 'application/octet-stream';
    const body = await request.arrayBuffer();
    await env.MEDIA.put(key, body, { httpMetadata: { contentType } });
    return jsonResponse({ Key: `${bucket}/${key}`, Id: key }, 200);
  }

  // List objects: POST /storage/v1/object/list/:bucket
  if (path.startsWith('/storage/v1/object/list/') && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const listed = await env.MEDIA.list({ prefix: body.prefix || '', limit: body.limit || 100 });
    return jsonResponse(
      (listed.objects || []).map((o) => ({
        name: o.key,
        id: o.key,
        updated_at: o.uploaded?.toISOString?.() || new Date().toISOString(),
        created_at: o.uploaded?.toISOString?.() || new Date().toISOString(),
        metadata: { size: o.size, mimetype: o.httpMetadata?.contentType || 'application/octet-stream' }
      }))
    );
  }

  // Delete objects: DELETE /storage/v1/object/:bucket
  if (path.startsWith('/storage/v1/object/') && request.method === 'DELETE') {
    const body = await request.json().catch(() => ({}));
    const prefixes = body.prefixes || [];
    for (const p of prefixes) {
      await env.MEDIA.delete(p);
    }
    return jsonResponse({ message: 'Deleted' });
  }

  return jsonResponse({ message: 'Storage route not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      if (url.pathname === '/health' || url.pathname === '/') {
        const counts = await env.DB.prepare(
          'SELECT (SELECT COUNT(*) FROM categories) AS categories, (SELECT COUNT(*) FROM products) AS products'
        ).first().catch(() => ({ categories: 0, products: 0 }));
        return jsonResponse({
          status: 'ok',
          service: 'pizzalab-api',
          database: 'cloudflare-d1',
          storage: 'cloudflare-r2',
          counts
        });
      }

      // Direct media serving: /media/<key>
      if (url.pathname.startsWith('/media/')) {
        const key = decodeURIComponent(url.pathname.slice('/media/'.length));
        const object = await env.MEDIA.get(key);
        if (!object) return new Response('Not found', { status: 404, headers: CORS_HEADERS });
        const headers = new Headers(CORS_HEADERS);
        object.writeHttpMetadata(headers);
        if (!headers.get('Content-Type')) headers.set('Content-Type', 'application/octet-stream');
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        return new Response(request.method === 'HEAD' ? null : object.body, { status: 200, headers });
      }

      // Supabase-compatible REST API
      if (url.pathname.startsWith('/rest/v1/')) {
        return await handleRest(request, env, url);
      }

      // Supabase-compatible Storage API
      if (url.pathname.startsWith('/storage/v1/')) {
        return await handleStorage(request, env, url);
      }

      // Minimal Auth stubs so supabase-js auth calls never error
      if (url.pathname.startsWith('/auth/v1/')) {
        if (url.pathname.endsWith('/user')) {
          return jsonResponse({ id: 'anon-user', role: 'authenticated', email: 'guest@pizzalab.local' });
        }
        if (url.pathname.endsWith('/logout')) {
          return new Response(null, { status: 204, headers: CORS_HEADERS });
        }
        return jsonResponse({
          access_token: 'cf-anon-token',
          token_type: 'bearer',
          expires_in: 3600 * 24 * 365,
          refresh_token: 'cf-refresh-token',
          user: { id: 'anon-user', role: 'authenticated', email: 'guest@pizzalab.local' }
        });
      }

      return jsonResponse({ error: 'Not found', path: url.pathname }, 404);
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', path: url.pathname, error: String(err?.message || err) }));
      return jsonResponse({ error: String(err?.message || err) }, 500);
    }
  }
};
