import { normalizeCryptoSymbol } from "./crypto-primary.mjs";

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

function parseLevels(rawLevels, descending, depth) {
  if (!Array.isArray(rawLevels)) return [];
  const levels = [];
  for (const row of rawLevels) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const price = Number(row[0]);
    const quantity = Number(row[1]);
    if (!Number.isFinite(price) || !Number.isFinite(quantity) || price <= 0 || quantity <= 0) {
      continue;
    }
    levels.push({
      price,
      quantity,
      notional_usd: roundNum(price * quantity, 2),
    });
  }
  levels.sort((a, b) => (descending ? b.price - a.price : a.price - b.price));
  return levels.slice(0, depth);
}

async function queryBinanceDepth(symbol, depth, fetchImpl, timeoutMs) {
  const pair = `${symbol}USDT`;
  const url = `https://data-api.binance.vision/api/v3/depth?symbol=${encodeURIComponent(pair)}&limit=${depth}`;
  const raw = await fetchJsonTimed(url, fetchImpl, timeoutMs);
  const bids = parseLevels(raw?.bids, true, depth);
  const asks = parseLevels(raw?.asks, false, depth);
  if (bids.length === 0 || asks.length === 0) {
    throw new Error("Empty Binance orderbook");
  }
  return { venue: "binance_vision", pair, quote: "USDT", bids, asks };
}

async function queryCoinbaseBook(symbol, depth, fetchImpl, timeoutMs) {
  const pair = `${symbol}-USD`;
  const url = `https://api.exchange.coinbase.com/products/${encodeURIComponent(pair)}/book?level=2`;
  const raw = await fetchJsonTimed(url, fetchImpl, timeoutMs);
  const bids = parseLevels(raw?.bids, true, depth);
  const asks = parseLevels(raw?.asks, false, depth);
  if (bids.length === 0 || asks.length === 0) {
    throw new Error("Empty Coinbase orderbook");
  }
  return { venue: "coinbase_exchange", pair, quote: "USD", bids, asks };
}

function simulateMarketFill(levels, orderUsd) {
  let remainingUsd = orderUsd;
  let filledUsd = 0;
  let filledBase = 0;

  for (const level of levels) {
    const levelUsd = level.price * level.quantity;
    if (levelUsd >= remainingUsd) {
      filledBase += remainingUsd / level.price;
      filledUsd += remainingUsd;
      remainingUsd = 0;
      break;
    }
    filledBase += level.quantity;
    filledUsd += levelUsd;
    remainingUsd -= levelUsd;
  }

  const avgPrice = filledBase > 0 ? filledUsd / filledBase : null;
  const filledPct = orderUsd > 0 ? Math.min(100, (filledUsd / orderUsd) * 100) : 0;
  return { avgPrice, filledPct };
}

export function simulateOrderbookMetrics(bids, asks, orderUsd) {
  const bestBid = bids[0].price;
  const bestAsk = asks[0].price;
  const midPrice = (bestBid + bestAsk) / 2;
  const spreadBps = midPrice > 0 ? ((bestAsk - bestBid) / midPrice) * 10000 : 0;

  const bidDepthUsd = bids.reduce((acc, l) => acc + l.price * l.quantity, 0);
  const askDepthUsd = asks.reduce((acc, l) => acc + l.price * l.quantity, 0);
  const totalDepthUsd = bidDepthUsd + askDepthUsd;
  const imbalanceRatio = totalDepthUsd > 0 ? (bidDepthUsd - askDepthUsd) / totalDepthUsd : 0;

  const buyFill = simulateMarketFill(asks, orderUsd);
  const sellFill = simulateMarketFill(bids, orderUsd);

  const buySlippageBps =
    buyFill.avgPrice !== null && midPrice > 0
      ? ((buyFill.avgPrice - midPrice) / midPrice) * 10000
      : null;
  const sellSlippageBps =
    sellFill.avgPrice !== null && midPrice > 0
      ? ((midPrice - sellFill.avgPrice) / midPrice) * 10000
      : null;

  return {
    best_bid: roundNum(bestBid, 6),
    best_ask: roundNum(bestAsk, 6),
    mid_price: roundNum(midPrice, 6),
    spread_bps: roundNum(spreadBps, 2),
    bid_depth_usd: roundNum(bidDepthUsd, 2),
    ask_depth_usd: roundNum(askDepthUsd, 2),
    imbalance_ratio: roundNum(imbalanceRatio, 4),
    buy_avg_price: roundNum(buyFill.avgPrice, 6),
    buy_slippage_bps: roundNum(buySlippageBps, 2),
    buy_filled_pct: roundNum(buyFill.filledPct, 2),
    sell_avg_price: roundNum(sellFill.avgPrice, 6),
    sell_slippage_bps: roundNum(sellSlippageBps, 2),
    sell_filled_pct: roundNum(sellFill.filledPct, 2),
  };
}

export async function fetchCryptoOrderbook(
  rawSymbol,
  { depth = 20, orderUsd = 10000, fetchImpl = fetch, timeoutMs = 6500 } = {}
) {
  const symbol = normalizeCryptoSymbol(rawSymbol);
  if (!symbol) {
    const err = new Error("Invalid 'symbol' parameter. Supply an alphanumeric ticker like BTC, ETH, SOL, or LINK.");
    err.status = 400;
    err.code = "invalid_symbol";
    throw err;
  }

  const parsedDepth = Number(depth);
  if (!Number.isFinite(parsedDepth)) {
    const err = new Error("Invalid 'depth' parameter. Expected an integer between 5 and 100.");
    err.status = 400;
    err.code = "invalid_depth";
    throw err;
  }
  const clampedDepth = Math.max(5, Math.min(100, Math.floor(parsedDepth)));

  const parsedOrderUsd = Number(orderUsd);
  if (!Number.isFinite(parsedOrderUsd)) {
    const err = new Error("Invalid 'order_usd' parameter. Expected a number between 100 and 5000000.");
    err.status = 400;
    err.code = "invalid_order_usd";
    throw err;
  }
  const clampedOrderUsd = Math.max(100, Math.min(5000000, parsedOrderUsd));

  const started = Date.now();
  const venueErrors = {};
  let source = null;

  try {
    source = await queryBinanceDepth(symbol, clampedDepth, fetchImpl, timeoutMs);
  } catch (err) {
    venueErrors.binance_vision = err?.message || String(err);
    try {
      source = await queryCoinbaseBook(symbol, clampedDepth, fetchImpl, timeoutMs);
    } catch (cbErr) {
      venueErrors.coinbase_exchange = cbErr?.message || String(cbErr);
    }
  }

  if (!source) {
    const err = new Error(`Symbol '${symbol}' L2 order book not found on Binance Vision or Coinbase Exchange.`);
    err.status = 404;
    err.code = "unknown_symbol";
    err.venue_errors = venueErrors;
    throw err;
  }

  const metrics = simulateOrderbookMetrics(source.bids, source.asks, clampedOrderUsd);

  return {
    symbol,
    pair: source.pair,
    quote: source.quote,
    venue: source.venue,
    timestamp: new Date().toISOString(),
    depth: clampedDepth,
    order_usd: clampedOrderUsd,
    best_bid: metrics.best_bid,
    best_ask: metrics.best_ask,
    mid_price: metrics.mid_price,
    spread_bps: metrics.spread_bps,
    bid_depth_usd: metrics.bid_depth_usd,
    ask_depth_usd: metrics.ask_depth_usd,
    imbalance_ratio: metrics.imbalance_ratio,
    slippage: {
      order_usd: clampedOrderUsd,
      buy_avg_price: metrics.buy_avg_price,
      buy_slippage_bps: metrics.buy_slippage_bps,
      buy_filled_pct: metrics.buy_filled_pct,
      sell_avg_price: metrics.sell_avg_price,
      sell_slippage_bps: metrics.sell_slippage_bps,
      sell_filled_pct: metrics.sell_filled_pct,
    },
    bids: source.bids,
    asks: source.asks,
    ...(Object.keys(venueErrors).length > 0 ? { venue_errors: venueErrors } : {}),
    elapsed_ms: Date.now() - started,
  };
}
