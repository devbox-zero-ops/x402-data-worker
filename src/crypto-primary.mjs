const KRAKEN_SYMBOL_MAP = Object.freeze({
  BTC: "XBT",
  DOGE: "XDG",
});

export function normalizeCryptoSymbol(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let sym = raw.trim().toUpperCase();
  sym = sym.replace(/[-/_](USD|USDT|USDC)$/i, "");
  if (!/^[A-Z0-9]{2,12}$/.test(sym)) return null;
  return sym;
}

async function fetchJsonTimed(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Venue timeout")), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "x402-data-worker/1.1 (+https://x402-data-worker.onrender.com)",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function queryCoinbase(symbol, fetchImpl, timeoutMs) {
  const pair = `${symbol}-USD`;
  const data = await fetchJsonTimed(
    `https://api.exchange.coinbase.com/products/${encodeURIComponent(pair)}/ticker`,
    fetchImpl,
    timeoutMs
  );
  const price = Number(data?.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid Coinbase ticker price");
  const bid = Number(data?.bid);
  const ask = Number(data?.ask);
  const volume = Number(data?.volume);
  const spreadBps =
    Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid
      ? Number((((ask - bid) / ((ask + bid) / 2)) * 10000).toFixed(2))
      : null;

  return {
    venue: "coinbase_exchange",
    pair,
    quote: "USD",
    price_usd: price,
    bid: Number.isFinite(bid) ? bid : null,
    ask: Number.isFinite(ask) ? ask : null,
    spread_bps: spreadBps,
    volume_24h_base: Number.isFinite(volume) ? volume : null,
    change_24h_pct: null,
    timestamp: data?.time || new Date().toISOString(),
  };
}

async function queryKraken(symbol, fetchImpl, timeoutMs) {
  const krakenBase = KRAKEN_SYMBOL_MAP[symbol] || symbol;
  const pair = `${krakenBase}USD`;
  const data = await fetchJsonTimed(
    `https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(pair)}`,
    fetchImpl,
    timeoutMs
  );
  if (Array.isArray(data?.error) && data.error.length > 0) {
    throw new Error(data.error.join("; "));
  }
  const resultObj = data?.result || {};
  const firstKey = Object.keys(resultObj)[0];
  if (!firstKey) throw new Error("Empty Kraken result");
  const t = resultObj[firstKey];
  const price = Number(t?.c?.[0]);
  if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid Kraken price");
  const bid = Number(t?.b?.[0]);
  const ask = Number(t?.a?.[0]);
  const open = Number(t?.o);
  const volume = Number(t?.v?.[1]);
  const spreadBps =
    Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid
      ? Number((((ask - bid) / ((ask + bid) / 2)) * 10000).toFixed(2))
      : null;
  const changePct =
    Number.isFinite(open) && open > 0 ? Number((((price - open) / open) * 100).toFixed(4)) : null;

  return {
    venue: "kraken",
    pair: firstKey,
    quote: "USD",
    price_usd: price,
    bid: Number.isFinite(bid) ? bid : null,
    ask: Number.isFinite(ask) ? ask : null,
    spread_bps: spreadBps,
    volume_24h_base: Number.isFinite(volume) ? volume : null,
    change_24h_pct: changePct,
    timestamp: new Date().toISOString(),
  };
}

async function queryBinanceVision(symbol, fetchImpl, timeoutMs) {
  const pair = `${symbol}USDT`;
  const data = await fetchJsonTimed(
    `https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${encodeURIComponent(pair)}`,
    fetchImpl,
    timeoutMs
  );
  const price = Number(data?.lastPrice);
  if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid Binance price");
  const bid = Number(data?.bidPrice);
  const ask = Number(data?.askPrice);
  const volume = Number(data?.volume);
  const changePct = Number(data?.priceChangePercent);
  const spreadBps =
    Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid
      ? Number((((ask - bid) / ((ask + bid) / 2)) * 10000).toFixed(2))
      : null;

  return {
    venue: "binance_vision",
    pair,
    quote: "USDT",
    price_usd: price,
    bid: Number.isFinite(bid) ? bid : null,
    ask: Number.isFinite(ask) ? ask : null,
    spread_bps: spreadBps,
    volume_24h_base: Number.isFinite(volume) ? volume : null,
    change_24h_pct: Number.isFinite(changePct) ? changePct : null,
    timestamp: data?.closeTime ? new Date(Number(data.closeTime)).toISOString() : new Date().toISOString(),
  };
}

function median(sorted) {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export async function fetchCryptoPrimary(rawSymbol, { fetchImpl = fetch, timeoutMs = 6000 } = {}) {
  const symbol = normalizeCryptoSymbol(rawSymbol);
  if (!symbol) {
    const err = new Error("Invalid 'symbol' parameter. Supply an alphanumeric ticker like BTC, ETH, SOL, or LINK.");
    err.status = 400;
    err.code = "invalid_symbol";
    throw err;
  }

  const started = Date.now();
  const venueTasks = [
    { name: "coinbase_exchange", run: () => queryCoinbase(symbol, fetchImpl, timeoutMs) },
    { name: "kraken", run: () => queryKraken(symbol, fetchImpl, timeoutMs) },
    { name: "binance_vision", run: () => queryBinanceVision(symbol, fetchImpl, timeoutMs) },
  ];

  const settled = await Promise.allSettled(venueTasks.map((v) => v.run()));
  const venues = [];
  const venueErrors = {};

  settled.forEach((res, idx) => {
    const name = venueTasks[idx].name;
    if (res.status === "fulfilled") {
      venues.push(res.value);
    } else {
      venueErrors[name] = res.reason?.message || String(res.reason);
    }
  });

  if (venues.length === 0) {
    const err = new Error(`Symbol '${symbol}' not found on primary spot venues (Coinbase, Kraken, Binance).`);
    err.status = 404;
    err.code = "unknown_symbol";
    err.venue_errors = venueErrors;
    throw err;
  }

  const prices = venues.map((v) => v.price_usd).sort((a, b) => a - b);
  const med = median(prices);
  const mean = prices.reduce((a, b) => a + b, 0) / prices.length;
  const minPrice = prices[0];
  const maxPrice = prices[prices.length - 1];
  const crossVenueSpreadBps = med > 0 ? Number((((maxPrice - minPrice) / med) * 10000).toFixed(2)) : 0;

  const spreads = venues.map((v) => v.spread_bps).filter((x) => typeof x === "number");
  const avgBidAskSpreadBps =
    spreads.length > 0 ? Number((spreads.reduce((a, b) => a + b, 0) / spreads.length).toFixed(2)) : null;

  const volumes = venues.map((v) => v.volume_24h_base).filter((x) => typeof x === "number");
  const totalVolBase = volumes.length > 0 ? Number(volumes.reduce((a, b) => a + b, 0).toFixed(4)) : null;

  const consensusStatus =
    venues.length === 1 ? "single_venue" : crossVenueSpreadBps <= 50 ? "healthy" : "divergent";

  return {
    symbol,
    timestamp: new Date().toISOString(),
    consensus: {
      status: consensusStatus,
      median_price_usd: Number(med.toFixed(6)),
      mean_price_usd: Number(mean.toFixed(6)),
      min_price_usd: Number(minPrice.toFixed(6)),
      max_price_usd: Number(maxPrice.toFixed(6)),
      cross_venue_spread_bps: crossVenueSpreadBps,
      avg_bid_ask_spread_bps: avgBidAskSpreadBps,
      total_24h_volume_base: totalVolBase,
      venues_succeeded: venues.length,
      venues_queried: venueTasks.length,
    },
    venues,
    ...(Object.keys(venueErrors).length > 0 ? { venue_errors: venueErrors } : {}),
    elapsed_ms: Date.now() - started,
  };
}
