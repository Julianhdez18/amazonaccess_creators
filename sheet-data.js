/* Lectura y procesamiento de Google Sheets en el navegador.
 * Replica la lógica de server.py (fetch_sheet_data, fetch_tabla_dinamica,
 * caché de 8 horas) para que el dashboard funcione en GitHub Pages sin servidor. */
(function (root) {
  "use strict";

  var SHEET_ID = "1kNXTPUPEZZwhgycjxht1Vip6p7ir51xvwt1diLyok_8";
  var SHEET_URL = "https://docs.google.com/spreadsheets/d/" + SHEET_ID + "/export?format=csv&gid=0";
  var TABLA_URL = "https://docs.google.com/spreadsheets/d/" + SHEET_ID + "/export?format=csv&gid=2041801245";

  var CACHE_KEY = "amazon-dashboard-cache";
  var CACHE_VERSION = 2;
  var CACHE_TTL_MS = 8 * 60 * 60 * 1000;

  var CREATOR_ALIASES = {
    alana: "Alana",
    rivers: "Rivers",
    natalia: "Natalia",
    juanguarnizo: "Juan Guarnizo"
  };
  var CREATOR_NAMES = ["Alana", "Rivers", "Natalia", "Juan Guarnizo"];

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  /* ── Utilidades (equivalentes a server.py) ── */

  function canonicalCreator(name) {
    var norm = String(name || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    return hasOwn(CREATOR_ALIASES, norm) ? CREATOR_ALIASES[norm] : null;
  }

  function cleanNumber(val) {
    if (val === undefined || val === null || val === "") return 0;
    var s = String(val).replace(/,/g, "").trim();
    return /^[+-]?\d+$/.test(s) ? parseInt(s, 10) : 0;
  }

  function isSi(value) {
    var normalized = String(value == null ? "" : value).trim().toLowerCase().replace(/á/g, "a");
    return normalized === "si";
  }

  function normalizeDesc(desc) {
    return String(desc).trim().toLowerCase()
      .replace(/á/g, "a").replace(/é/g, "e").replace(/í/g, "i")
      .replace(/ó/g, "o").replace(/ú/g, "u");
  }

  /* Valor de una columna; si no existe devuelve el default (como row.get en Python). */
  function get(row, key, def) {
    if (!hasOwn(row, key)) return def;
    var v = row[key];
    return v === undefined || v === null ? "" : v;
  }

  /* Primera columna cuyo nombre cumple el predicado (búsqueda flexible). */
  function findKey(row, predicate) {
    var keys = Object.keys(row);
    for (var i = 0; i < keys.length; i++) {
      if (predicate(keys[i])) return keys[i];
    }
    return undefined;
  }

  /* CSV con comillas (RFC 4180). Devuelve un objeto por fila, como csv.DictReader. */
  function parseCsv(text) {
    var s = String(text || "").replace(/^﻿/, "");
    var rows = [], row = [], field = "", i = 0, quoted = false;
    while (i < s.length) {
      var ch = s[i];
      if (quoted) {
        if (ch === '"') {
          if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
          quoted = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"') { quoted = true; i++; continue; }
      if (ch === ",") { row.push(field); field = ""; i++; continue; }
      if (ch === "\r") { i++; continue; }
      if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
      field += ch; i++;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    if (!rows.length) return [];

    var header = rows[0], out = [];
    for (var r = 1; r < rows.length; r++) {
      var vals = rows[r];
      if (vals.length === 1 && vals[0] === "") continue;
      var obj = {};
      for (var c = 0; c < header.length; c++) {
        obj[header[c]] = c < vals.length ? vals[c] : undefined;
      }
      out.push(obj);
    }
    return out;
  }

  /* ── Tabla dinámica (máximos) ── */

  function buildMaximos(tablaRows) {
    var maximos = new Map(), maximosNorm = new Map();
    var maximosDesc = new Map(), maximosDescNorm = new Map();

    tablaRows.forEach(function (row) {
      var dk = findKey(row, function (k) { return k.toLowerCase().trim() === "descripción"; });
      var desc = dk !== undefined ? String(row[dk] == null ? "" : row[dk]).trim() : "";

      var ik = findKey(row, function (k) {
        var n = k.toLowerCase().trim();
        return n === "influencer" || n === "content creator";
      });
      var infl = ik !== undefined ? String(row[ik] == null ? "" : row[ik]).trim() : "";
      infl = canonicalCreator(infl) || infl;

      if (desc) {
        var values = {
          v: cleanNumber(get(row, "Views", 0)) || cleanNumber(get(row, "MAX de Views", 0)),
          l: cleanNumber(get(row, "Likes", 0)) || cleanNumber(get(row, "MAX de Likes", 0)),
          c: cleanNumber(get(row, "Comments", 0)) || cleanNumber(get(row, "MAX de Comments", 0)),
          s: cleanNumber(get(row, "Compartir", 0)) || cleanNumber(get(row, "MAX de Compartir", 0)),
          sv: cleanNumber(get(row, "Save", 0)) || cleanNumber(get(row, "MAX de Save", 0)),
          r: cleanNumber(get(row, "Repost", 0)) || cleanNumber(get(row, "MAX de Repost", 0))
        };
        if (infl) {
          maximos.set(JSON.stringify([desc, infl]), values);
          maximosNorm.set(JSON.stringify([normalizeDesc(desc), infl]), values);
        }
        maximosDesc.set(desc, values);
        maximosDescNorm.set(normalizeDesc(desc), values);
      }
    });

    return { maximos: maximos, maximosNorm: maximosNorm, maximosDesc: maximosDesc, maximosDescNorm: maximosDescNorm };
  }

  /* ── Procesamiento principal (equivalente a fetch_sheet_data) ── */

  function processSheet(mainCsv, tablaCsv) {
    var rows = parseCsv(mainCsv);

    var tablaRows = [];
    try {
      tablaRows = parseCsv(tablaCsv);
    } catch (e) {
      console.warn("No se pudo leer la tabla dinámica:", e);
    }
    var m = buildMaximos(tablaRows);

    var pubs = new Map();
    rows.forEach(function (row) {
      var link = String(get(row, "Link", "")).trim();
      var views = cleanNumber(get(row, "Views", 0));

      var mk = findKey(row, function (k) { return k.toLowerCase() === "marca"; });
      var marca = mk !== undefined ? String(row[mk] == null ? "" : row[mk]).trim().toLowerCase() : "";

      var creator = canonicalCreator(String(get(row, "Content creator", "")).trim());

      if (!link) return;
      if (marca !== "amazon") return;
      if (creator === null) return;

      if (!pubs.has(link)) {
        pubs.set(link, {
          n: get(row, "Descripción", "Publicación"),
          u: get(row, "User", ""),
          p: get(row, "Platform", ""),
          f: get(row, "Format", ""),
          cc: creator,
          pp: isSi(get(row, "Product Placement", "")),
          img: get(row, "imagen", ""),
          link: link,
          snaps: [],
          labs: [],
          l: 0, c: 0, s: 0, sv: 0, r: 0
        });
      }

      var pub = pubs.get(link);
      pub.snaps.push(views);
      pub.labs.push(get(row, "Date + hour", ""));
      pub.l = cleanNumber(get(row, "Likes")) || pub.l;
      pub.c = cleanNumber(get(row, "Comments")) || pub.c;
      pub.s = cleanNumber(get(row, "Compartir")) || pub.s;
      pub.sv = cleanNumber(get(row, "Save")) || pub.sv;
      pub.r = cleanNumber(get(row, "Repost")) || pub.r;
    });

    var posts = [];
    pubs.forEach(function (pub) {
      var desc = String(pub.n).trim();
      var descNorm = normalizeDesc(desc);
      var creator = pub.cc;

      var values = m.maximos.get(JSON.stringify([desc, creator]))
        || m.maximosNorm.get(JSON.stringify([descNorm, creator]))
        || m.maximosDesc.get(desc)
        || m.maximosDescNorm.get(descNorm);

      if (values) {
        pub.v = values.v; pub.l = values.l; pub.c = values.c;
        pub.s = values.s; pub.sv = values.sv; pub.r = values.r;
      } else {
        pub.v = pub.snaps.length ? Math.max.apply(null, pub.snaps) : 0;
      }
      posts.push(pub);
    });

    posts.sort(function (a, b) { return b.v - a.v; });

    /* Sentimiento por influencer (lee todas las filas, como en server.py) */
    function emptyBucket() {
      return { total: 0, counts: { Positivo: 0, Neutral: 0, Negativo: 0 } };
    }
    var sentiment = { General: emptyBucket() };
    CREATOR_NAMES.forEach(function (c) { sentiment[c] = emptyBucket(); });

    rows.forEach(function (row) {
      var ik = findKey(row, function (k) { return k.toLowerCase() === "influencer"; });
      var infl = ik !== undefined ? String(row[ik] == null ? "" : row[ik]).trim() : "";
      infl = canonicalCreator(infl) || infl;

      var pos = cleanNumber(get(row, "Positivo", 0));
      var neu = cleanNumber(get(row, "Neutral", 0));
      var neg = cleanNumber(get(row, "Negativo", 0));
      var total = pos + neu + neg;
      if (total > 0) {
        var targets = [sentiment.General];
        if (hasOwn(sentiment, infl)) targets.push(sentiment[infl]);
        targets.forEach(function (b) {
          b.total += total;
          b.counts.Positivo += pos;
          b.counts.Neutral += neu;
          b.counts.Negativo += neg;
        });
      }
    });

    if (sentiment.General.total === 0) {
      sentiment.General = { total: 630, counts: { Positivo: 381, Neutral: 175, Negativo: 74 } };
      sentiment.Alana = { total: 630, counts: { Positivo: 381, Neutral: 175, Negativo: 74 } };
    }

    return { posts: posts, sentiment: sentiment, lastUpdated: new Date().toISOString() };
  }

  /* ── Red y caché ── */

  function fetchText(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    });
  }

  function fetchFresh() {
    return fetchText(SHEET_URL).then(function (mainCsv) {
      return fetchText(TABLA_URL).then(
        function (tablaCsv) { return processSheet(mainCsv, tablaCsv); },
        function (e) {
          console.warn("Tabla dinámica no disponible:", e);
          return processSheet(mainCsv, "");
        }
      );
    });
  }

  function readCache() {
    try {
      var payload = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
      if (!payload || payload.version !== CACHE_VERSION) return null;
      if (!payload.data || !Array.isArray(payload.data.posts)) return null;
      return payload;
    } catch (e) {
      return null;
    }
  }

  function writeCache(data, cachedAt) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ version: CACHE_VERSION, cached_at: cachedAt, data: data }));
    } catch (e) {
      console.warn("No se pudo guardar la caché local:", e);
    }
  }

  /* Igual que get_dashboard_data en server.py: caché de 8 horas, actualización manual y
   * último dato válido si Sheets falla. */
  function getDashboardData(forceRefresh) {
    var cached = readCache();
    if (!forceRefresh && cached && Date.now() - cached.cached_at < CACHE_TTL_MS) {
      return Promise.resolve(cached.data);
    }
    return fetchFresh().then(
      function (fresh) {
        writeCache(fresh, Date.now());
        return fresh;
      },
      function (e) {
        if (cached) return Object.assign({}, cached.data, { cacheStale: true });
        return { posts: [], sentiment: {}, error: String((e && e.message) || e) };
      }
    );
  }

  var api = {
    getDashboardData: getDashboardData,
    processSheet: processSheet,
    parseCsv: parseCsv
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.AmazonData = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
