import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  FlatList,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';

const API_BASE = 'https://eu-central-1.mmt.gg/api/v1';
const API_KEY = process.env.MMT_API_KEY ?? '';
const WS_URL = `wss://eu-central-1.mmt.gg/api/v1/ws?api_key=${API_KEY}`;

const EXCHANGES = [
  'binancef',
  'bybitf',
  'okxf',
  'deribitf',
  'hyperliquid',
  'bitmexf',
  'bybitf-inverse',
  'binance',
  'bybit',
  'coinbase',
  'okx',
  'kraken',
];

type Market = {
  symbol: string;
  change24h?: number;
};

type Stats = {
  mp?: number; // mark price
  fr?: number; // funding rate
  lb?: number; // long bias
  ls?: number; // short bias
  vb?: number; // buy volume
  vs?: number; // sell volume
};

type SortKey = 'symbol' | 'price' | 'change24h' | 'funding' | 'long' | 'buy' | 'delta';

type Flash = 'up' | 'down' | undefined;

const formatNumber = (value?: number, decimals = 2) => {
  if (value === undefined || Number.isNaN(value)) return '--';
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(value);
};

const formatPct = (value?: number, decimals = 2) => {
  if (value === undefined || Number.isNaN(value)) return '--';
  const sign = value > 0 ? '+' : '';
  return `${sign}${formatNumber(value, decimals)}%`;
};

const parseChange24h = (m: any): number | undefined => {
  const candidates = [m.change24h, m.pct24h, m.pct, m.p24, m['24h']];
  for (const c of candidates) {
    const n = Number(c);
    if (!Number.isNaN(n)) return n;
  }
  return undefined;
};

const LiveIndicator = () => {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 600, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 600, useNativeDriver: true }),
      ])
    ).start();
  }, [pulse]);
  return (
    <View style={styles.liveContainer}>
      <Animated.View
        style={[
          styles.liveDot,
          {
            opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }),
            transform: [
              {
                scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1.2] }),
              },
            ],
          },
        ]}
      />
      <Text style={styles.liveText}>LIVE</Text>
    </View>
  );
};

export default function ScreenerScreen() {
  const router = useRouter();
  const [exchange, setExchange] = useState(EXCHANGES[0]);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [statsMap, setStatsMap] = useState<Record<string, Stats>>({});
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('symbol');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [flashMap, setFlashMap] = useState<Record<string, Flash>>({});
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastPriceRef = useRef<Record<string, number>>({});
  const lastFundingRef = useRef<Record<string, number>>({});

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const loadMarkets = async () => {
    try {
      const res = await fetch(`${API_BASE}/markets?exchange=${exchange}`, {
        headers: { 'X-API-Key': API_KEY },
      });
      const data = await res.json();
      const list: Market[] = (Array.isArray(data) ? data : data?.markets || []).map((m: any) => ({
        symbol: m.symbol || m.s || m.name || m.id,
        change24h: parseChange24h(m),
      }));
      setMarkets(list.filter((m) => !!m.symbol));
    } catch (e) {
      console.warn('Failed to load markets', e);
      setMarkets([]);
    }
  };

  useEffect(() => {
    loadMarkets();
    Haptics.selectionAsync();
  }, [exchange]);

  useEffect(() => {
    if (!markets.length) return;
    if (wsRef.current) wsRef.current.close();
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    ws.onopen = () => {
      markets.forEach((m) => {
        ws.send(
          JSON.stringify({
            type: 'subscribe',
            channel: 'stats',
            exchange,
            symbol: m.symbol,
            tf: '1m',
          })
        );
      });
    };

    ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        const payload = msg.data || msg;
        const symbol = payload.symbol || msg.symbol;
        if (!symbol) return;
        const next: Stats = {
          mp: payload.mp ?? payload.markPrice ?? payload.price,
          fr: payload.fr ?? payload.fundingRate,
          lb: payload.lb ?? payload.longBias,
          ls: payload.ls ?? payload.shortBias,
          vb: payload.vb ?? payload.buyVolume,
          vs: payload.vs ?? payload.sellVolume,
        };

        setStatsMap((prev) => ({ ...prev, [symbol]: { ...prev[symbol], ...next } }));
        setLastUpdate(new Date());

        const prevPrice = lastPriceRef.current[symbol];
        if (next.mp !== undefined && prevPrice !== undefined && prevPrice !== 0) {
          const pct = ((next.mp - prevPrice) / prevPrice) * 100;
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          if (Math.abs(pct) > 0.5) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          } else if (Math.abs(pct) > 0.1) {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          }
          setFlashMap((prev) => ({ ...prev, [symbol]: pct >= 0 ? 'up' : 'down' }));
          setTimeout(() =>
            setFlashMap((prev) => ({ ...prev, [symbol]: undefined })),
            350
          );
        }
        if (next.mp !== undefined) lastPriceRef.current[symbol] = next.mp;

        const prevFr = lastFundingRef.current[symbol];
        if (prevFr !== undefined && next.fr !== undefined) {
          if (Math.abs(next.fr - prevFr) > 0.01) {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
          }
        }
        if (next.fr !== undefined) lastFundingRef.current[symbol] = next.fr;
      } catch (e) {
        console.warn('WS parse error', e);
      }
    };

    ws.onerror = (e) => console.warn('WS error', e);
    ws.onclose = () => {};

    return () => {
      ws.close();
    };
  }, [exchange, markets]);

  const filtered = useMemo(() => {
    const s = search.trim().toUpperCase();
    const list = markets.filter((m) => (s ? m.symbol.toUpperCase().includes(s) : true));
    const sorted = [...list].sort((a, b) => {
      const aStats = statsMap[a.symbol] || {};
      const bStats = statsMap[b.symbol] || {};
      const dir = sortDir === 'asc' ? 1 : -1;
      switch (sortKey) {
        case 'symbol':
          return a.symbol.localeCompare(b.symbol) * dir;
        case 'price':
          return ((aStats.mp || 0) - (bStats.mp || 0)) * dir;
        case 'change24h':
          return ((a.change24h || 0) - (b.change24h || 0)) * dir;
        case 'funding':
          return ((aStats.fr || 0) - (bStats.fr || 0)) * dir;
        case 'long':
          return ((aStats.lb || 0) - (bStats.lb || 0)) * dir;
        case 'buy':
          return ((aStats.vb || 0) - (bStats.vb || 0)) * dir;
        case 'delta':
          return (((aStats.vb || 0) - (aStats.vs || 0)) - ((bStats.vb || 0) - (bStats.vs || 0))) * dir;
        default:
          return 0;
      }
    });
    return sorted;
  }, [markets, statsMap, search, sortKey, sortDir]);

  const totals = useMemo(() => {
    let buy = 0;
    let sell = 0;
    Object.values(statsMap).forEach((s) => {
      buy += s.vb || 0;
      sell += s.vs || 0;
    });
    return { buy, sell };
  }, [statsMap]);

  const renderHeaderCell = (label: string, key: SortKey) => (
    <Pressable onPress={() => handleSort(key)} style={styles.headerCell}>
      <Text style={styles.headerText}>{label}</Text>
    </Pressable>
  );

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.topBar}>
        <Text style={styles.title}>MMT SCREENER</Text>
        <LiveIndicator />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.exchangeTabs}>
        {EXCHANGES.map((ex) => (
          <Pressable
            key={ex}
            onPress={() => {
              setExchange(ex);
              Haptics.selectionAsync();
            }}
            style={[styles.exchangeTab, ex === exchange && styles.exchangeTabActive]}
          >
            <Text style={[styles.exchangeText, ex === exchange && styles.exchangeTextActive]}>
              {ex.toUpperCase()}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      <View style={styles.searchRow}>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Filter symbol..."
          placeholderTextColor="#556"
          style={styles.searchInput}
        />
        <Text style={styles.timestamp}>
          {lastUpdate ? `Last: ${lastUpdate.toLocaleTimeString()}` : 'Waiting for ticks...'}
        </Text>
      </View>

      <View style={styles.tableHeader}>
        {renderHeaderCell('Symbol', 'symbol')}
        {renderHeaderCell('Price', 'price')}
        {renderHeaderCell('24h%', 'change24h')}
        {renderHeaderCell('Funding', 'funding')}
        {renderHeaderCell('Long%', 'long')}
        {renderHeaderCell('Buy Vol', 'buy')}
        {renderHeaderCell('Delta', 'delta')}
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.symbol}
        contentContainerStyle={styles.tableBody}
        renderItem={({ item }) => {
          const stats = statsMap[item.symbol] || {};
          const flash = flashMap[item.symbol];
          const delta = (stats.vb || 0) - (stats.vs || 0);
          return (
            <Pressable
              onPress={() => {
                Haptics.selectionAsync();
                router.push({ pathname: '/symbol/[symbol]', params: { symbol: item.symbol, exchange } });
              }}
              style={styles.row}
            >
              <Text style={styles.cell}>{item.symbol}</Text>
              <Text style={[styles.cell, flash === 'up' && styles.flashUp, flash === 'down' && styles.flashDown]}>
                {formatNumber(stats.mp, 2)}
              </Text>
              <Text style={[styles.cell, (item.change24h || 0) >= 0 ? styles.pos : styles.neg]}>
                {formatPct(item.change24h, 2)}
              </Text>
              <Text style={styles.cell}>{formatPct(stats.fr, 4)}</Text>
              <Text style={styles.cell}>{formatNumber(stats.lb, 2)}</Text>
              <Text style={styles.cell}>{formatNumber(stats.vb, 0)}</Text>
              <Text style={[styles.cell, delta >= 0 ? styles.pos : styles.neg]}>
                {formatNumber(delta, 0)}
              </Text>
            </Pressable>
          );
        }}
      />

      <View style={styles.bottomBar}>
        <Text style={styles.bottomText}>Buy {formatNumber(totals.buy, 0)}</Text>
        <View style={styles.volumeBar}>
          <View
            style={[
              styles.buyBar,
              {
                flex: totals.buy + totals.sell === 0 ? 1 : totals.buy,
              },
            ]}
          />
          <View
            style={[
              styles.sellBar,
              {
                flex: totals.buy + totals.sell === 0 ? 1 : totals.sell,
              },
            ]}
          />
        </View>
        <Text style={styles.bottomText}>Sell {formatNumber(totals.sell, 0)}</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#0a0a0a',
  },
  topBar: {
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  title: {
    fontSize: 16,
    letterSpacing: 2,
    color: '#dfe6e9',
    fontFamily: 'SpaceMono_400Regular',
  },
  liveContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#00ff9c',
  },
  liveText: {
    color: '#00ff9c',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 12,
  },
  exchangeTabs: {
    maxHeight: 44,
    paddingHorizontal: 8,
  },
  exchangeTab: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 6,
    backgroundColor: '#111',
    marginHorizontal: 6,
  },
  exchangeTabActive: {
    backgroundColor: '#223',
    borderWidth: 1,
    borderColor: '#4f6bff',
  },
  exchangeText: {
    color: '#8892b0',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 12,
  },
  exchangeTextActive: {
    color: '#dfe6e9',
  },
  searchRow: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 6,
    gap: 8,
  },
  searchInput: {
    backgroundColor: '#111',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    color: '#dfe6e9',
    fontFamily: 'SpaceMono_400Regular',
  },
  timestamp: {
    color: '#667',
    fontSize: 11,
    fontFamily: 'SpaceMono_400Regular',
  },
  tableHeader: {
    flexDirection: 'row',
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: '#1b1b1b',
    backgroundColor: '#0f0f0f',
  },
  headerCell: {
    flex: 1,
    paddingHorizontal: 4,
  },
  headerText: {
    color: '#9fb3c8',
    fontSize: 11,
    fontFamily: 'SpaceMono_400Regular',
  },
  tableBody: {
    paddingBottom: 80,
  },
  row: {
    flexDirection: 'row',
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderColor: '#141414',
  },
  cell: {
    flex: 1,
    color: '#dfe6e9',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 12,
  },
  flashUp: {
    color: '#00ff9c',
  },
  flashDown: {
    color: '#ff5c7c',
  },
  pos: {
    color: '#00ff9c',
  },
  neg: {
    color: '#ff5c7c',
  },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#0f0f0f',
    borderTopWidth: 1,
    borderColor: '#1f1f1f',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  bottomText: {
    color: '#dfe6e9',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 11,
  },
  volumeBar: {
    flex: 1,
    flexDirection: 'row',
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
    backgroundColor: '#131313',
  },
  buyBar: {
    backgroundColor: '#00ff9c',
  },
  sellBar: {
    backgroundColor: '#ff5c7c',
  },
});
