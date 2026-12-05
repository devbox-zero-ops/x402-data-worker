import { normalizeCryptoSymbol } from "./crypto-primary.mjs";

export const ALLOWED_INTERVALS = Object.freeze(["5m", "15m", "1h", "4h", "1d"]);

const INTERVAL_META = Object.freeze({
  "5m": { seconds: 300, coinbaseGranularity: 300, aggregateFactor: 1, periodsPerYear: 105120 },
  "15m": { seconds: 900, coinbaseGranularity: 900, aggregateFactor: 1, periodsPerYear: 35040 },
  "1h": { seconds: 3600, coinbaseGranularity: 3600, aggregateFactor: 1, periodsPerYear: 8760 },
  "4h": { seconds: 14400, coinbaseGranularity: 3600, aggregateFactor: 4, periodsPerYear: 2190 },
  "1d": { seconds: 86400, coinbaseGranularity: 86400, aggregateFactor: 1, periodsPerYear: 365 },
});

function roundNum(val, decimals = 6) {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  return Number(val.toFixed(decimals));
}

async function fetchJsonTimed(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Venue timeout")), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "x402-data-worker/1.2 (+https://x402-data-worker.onrender.com)",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.httpStatus = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function queryBinanceKlines(symbol, interval, limit, fetchImpl, timeoutMs) {
  const pair = `${symbol}USDT`;
  const url = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(pair)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  const raw = await fetchJsonTimed(url, fetchImpl, timeoutMs);
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("Empty Binance klines response");
  }

  const candles = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openMs = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    if (
      !Number.isFinite(openMs) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume)
    ) {
      continue;
    }
    candles.push({
      open_time: new Date(openMs).toISOString(),
      open,
      high,
      low,
      close,
      volume,
    });
  }

  if (candles.length === 0) {
    throw new Error("No valid Binance candles parsed");
  }

  return { venue: "binance_vision", pair, quote: "USDT", candles };
}

async function queryCoinbaseCandles(symbol, interval, limit, fetchImpl, timeoutMs) {
  const pair = `${symbol}-USD`;
  const meta = INTERVAL_META[interval];
  const url = `https://api.exchange.coinbase.com/products/${encodeURIComponent(pair)}/candles?granularity=${meta.coinbaseGranularity}`;
  const raw = await fetchJsonTimed(url, fetchImpl, timeoutMs);
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("Empty Coinbase candles response");
  }

  // Coinbase returns [timeSec, low, high, open, close, volume] in descending time order
  const parsed = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const timeSec = Number(row[0]);
    const low = Number(row[1]);
    const high = Number(row[2]);
    const open = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    if (
      !Number.isFinite(timeSec) ||
      !Number.isFinite(low) ||
      !Number.isFinite(high) ||
      !Number.isFinite(open) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume)
    ) {
      continue;
    }
    parsed.push({ timeSec, open, high, low, close, volume });
  }

  if (parsed.length === 0) {
    throw new Error("No valid Coinbase candles parsed");
  }

  parsed.sort((a, b) => a.timeSec - b.timeSec);

  let grouped = parsed;
  if (meta.aggregateFactor > 1) {
    const bucketSec = meta.seconds;
    const buckets = new Map();
    for (const c of parsed) {
      const bucketStart = Math.floor(c.timeSec / bucketSec) * bucketSec;
      const existing = buckets.get(bucketStart);
      if (!existing) {
        buckets.set(bucketStart, {
          timeSec: bucketStart,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        });
      } else {
        existing.high = Math.max(existing.high, c.high);
        existing.low = Math.min(existing.low, c.low);
        existing.close = c.close;
        existing.volume += c.volume;
      }
    }
    grouped = [...buckets.values()].sort((a, b) => a.timeSec - b.timeSec);
  }

  const candles = grouped.slice(-limit).map((c) => ({
    open_time: new Date(c.timeSec * 1000).toISOString(),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: roundNum(c.volume, 8),
  }));

  return { venue: "coinbase_exchange", pair, quote: "USD", candles };
}

function simpleMovingAverage(values, period) {
  if (values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i += 1) {
    sum += values[i];
  }
  return sum / period;
}

function computeWilderRsi(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i += 1) {
    const delta = closes[i] - closes[i - 1];
    if (delta >= 0) gainSum += delta;
    else lossSum += -delta;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  for (let i = period + 1; i < closes.length; i += 1) {
    const delta = closes[i] - closes[i - 1];
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgGain === 0 && avgLoss === 0) return 50;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function computeWilderAtr(candles, period = 14) {
  if (candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i += 1) {
    const cur = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }

  let atr = trs.slice(0, period).reduce((acc, v) => acc + v, 0) / period;
  for (let i = period; i < trs.length; i += 1) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

export function computeOhlcvIndicators(candles, interval = "1h") {
  const closes = candles.map((c) => c.close);
  const first = candles[0];
  const last = candles[candles.length - 1];

  const sma7 = simpleMovingAverage(closes, 7);
  const sma20 = simpleMovingAverage(closes, 20);
  const rsi14 = computeWilderRsi(closes, 14);
  const atr14 = computeWilderAtr(candles, 14);

  const periodReturnPct =
    first.open > 0 ? ((last.close - first.open) / first.open) * 100 : 0;

  // Annualized realized volatility from log returns
  const logReturns = [];
  for (let i = 1; i < closes.length; i += 1) {
    if (closes[i - 1] > 0 && closes[i] > 0) {
      logReturns.push(Math.log(closes[i] / closes[i - 1]));
    }
  }
  let realizedVolPct = 0;
  if (logReturns.length >= 2) {
    const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
    const variance =
      logReturns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (logReturns.length - 1);
    const periodsPerYear = INTERVAL_META[interval]?.periodsPerYear || 8760;
    realizedVolPct = Math.sqrt(variance) * Math.sqrt(periodsPerYear) * 100;
  }

  let highPeriod = -Infinity;
  let lowPeriod = Infinity;
  for (const c of candles) {
    if (c.high > highPeriod) highPeriod = c.high;
    if (c.low < lowPeriod) lowPeriod = c.low;
  }

  let trend = "sideways";
  if (sma7 !== null && sma20 !== null && sma20 > 0) {
    const smaDiffPct = ((sma7 - sma20) / sma20) * 100;
    if ((last.close > sma7 && sma7 > sma20 && smaDiffPct >= 0.2) || (periodReturnPct >= 1.0 && last.close >= sma7)) {
      trend = "bullish";
    } else if ((last.close < sma7 && sma7 < sma20 && smaDiffPct <= -0.2) || (periodReturnPct <= -1.0 && last.close <= sma7)) {
      trend = "bearish";
    }
  } else if (periodReturnPct >= 0.5) {
    trend = "bullish";
  } else if (periodReturnPct <= -0.5) {
    trend = "bearish";
  }

  return {
    sma_7: roundNum(sma7, 6),
    sma_20: roundNum(sma20, 6),
    rsi_14: roundNum(rsi14, 2),
    atr_14: roundNum(atr14, 6),
    period_return_pct: roundNum(periodReturnPct, 4),
    realized_volatility_pct: roundNum(realizedVolPct, 2),
    high_period: roundNum(highPeriod, 6),
    low_period: roundNum(lowPeriod, 6),
    trend,
  };
}

export async function fetchCryptoOhlcv(
  rawSymbol,
  { interval = "1h", limit = 24, fetchImpl = fetch, timeoutMs = 6500 } = {}
) {
  const symbol = normalizeCryptoSymbol(rawSymbol);
  if (!symbol) {
    const err = new Error("Invalid 'symbol' parameter. Supply an alphanumeric ticker like BTC, ETH, SOL, or LINK.");
    err.status = 400;
    err.code = "invalid_symbol";
    throw err;
  }

  const normalizedInterval = String(interval || "1h").trim().toLowerCase();
  if (!ALLOWED_INTERVALS.includes(normalizedInterval)) {
    const err = new Error(
      `Invalid 'interval' parameter '${interval}'. Allowed values: ${ALLOWED_INTERVALS.join(", ")}.`
    );
    err.status = 400;
    err.code = "invalid_interval";
    throw err;
  }

  const parsedLimit = Number(limit);
  if (!Number.isFinite(parsedLimit)) {
    const err = new Error("Invalid 'limit' parameter. Expected an integer between 5 and 200.");
    err.status = 400;
    err.code = "invalid_limit";
    throw err;
  }
  const clampedLimit = Math.max(5, Math.min(200, Math.floor(parsedLimit)));

  const started = Date.now();
  const venueErrors = {};
  let source = null;

  try {
    source = await queryBinanceKlines(symbol, normalizedInterval, clampedLimit, fetchImpl, timeoutMs);
  } catch (err) {
    venueErrors.binance_vision = err?.message || String(err);
    try {
      source = await queryCoinbaseCandles(symbol, normalizedInterval, clampedLimit, fetchImpl, timeoutMs);
    } catch (cbErr) {
      venueErrors.coinbase_exchange = cbErr?.message || String(cbErr);
    }
  }

  if (!source) {
    const err = new Error(`Symbol '${symbol}' OHLCV klines not found on Binance Vision or Coinbase Exchange.`);
    err.status = 404;
    err.code = "unknown_symbol";
    err.venue_errors = venueErrors;
    throw err;
  }

  const indicators = computeOhlcvIndicators(source.candles, normalizedInterval);
  const latest = source.candles[source.candles.length - 1];

  return {
    symbol,
    pair: source.pair,
    quote: source.quote,
    venue: source.venue,
    interval: normalizedInterval,
    limit: clampedLimit,
    timestamp: new Date().toISOString(),
    latest_close: latest.close,
    indicators,
    candle_count: source.candles.length,
    candles: source.candles,
    ...(Object.keys(venueErrors).length > 0 ? { venue_errors: venueErrors } : {}),
    elapsed_ms: Date.now() - started,
  };
}
