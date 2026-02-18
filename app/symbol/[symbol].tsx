import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  SafeAreaView,
  StyleSheet,
  Text,
  View,
  ScrollView,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';

const API_BASE = 'https://eu-central-1.mmt.gg/api/v1';
const API_KEY = process.env.MMT_API_KEY ?? '';
const WS_URL = `wss://eu-central-1.mmt.gg/api/v1/ws?api_key=${API_KEY}`;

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

type Stats = {
  mp?: number;
  fr?: number;
  lb?: number;
  ls?: number;
  vb?: number;
  vs?: number;
};

type Orderbook = {
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
};

export default function SymbolDetailScreen() {
  const router = useRouter();
  const { symbol, exchange } = useLocalSearchParams<{ symbol: string; exchange: string }>();
  const [stats, setStats] = useState<Stats>({});
  const [orderbook, setOrderbook] = useState<Orderbook>({ bids: [], asks: [] });
  const [cumulativeDelta, setCumulativeDelta] = useState(0);
  const priceAnim = useRef(new Animated.Value(0)).current;
  const lastPriceRef = useRef<number | undefined>();
  const lastFundingRef = useRef<number | undefined>();

  useEffect(() => {
    if (!symbol || !exchange) return;
    const ws = new WebSocket(WS_URL);
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'subscribe',
          channel: 'stats',
          exchange,
          symbol,
          tf: '1m',
        })
      );
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        const payload = msg.data || msg;
        const next: Stats = {
          mp: payload.mp ?? payload.markPrice ?? payload.price,
          fr: payload.fr ?? payload.fundingRate,
          lb: payload.lb ?? payload.longBias,
          ls: payload.ls ?? payload.shortBias,
          vb: payload.vb ?? payload.buyVolume,
          vs: payload.vs ?? payload.sellVolume,
        };
        setStats((prev) => ({ ...prev, ...next }));
        if (next.vb !== undefined && next.vs !== undefined) {
          setCumulativeDelta((prev) => prev + (next.vb! - next.vs!));
        }

        if (next.mp !== undefined && lastPriceRef.current !== undefined) {
          const pct = ((next.mp - lastPriceRef.current) / lastPriceRef.current) * 100;
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          if (Math.abs(pct) > 0.5) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          } else if (Math.abs(pct) > 0.1) {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          }
        }
        if (next.mp !== undefined) lastPriceRef.current = next.mp;

        if (next.fr !== undefined && lastFundingRef.current !== undefined) {
          if (Math.abs(next.fr - lastFundingRef.current) > 0.01) {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
          }
        }
        if (next.fr !== undefined) lastFundingRef.current = next.fr;

        Animated.sequence([
          Animated.timing(priceAnim, { toValue: 1, duration: 120, useNativeDriver: true }),
          Animated.timing(priceAnim, { toValue: 0, duration: 120, useNativeDriver: true }),
        ]).start();
      } catch (e) {
        console.warn('WS parse error', e);
      }
    };
    return () => ws.close();
  }, [symbol, exchange]);

  useEffect(() => {
    if (!symbol || !exchange) return;
    let active = true;
    const fetchBook = async () => {
      try {
        const res = await fetch(`${API_BASE}/orderbook?exchange=${exchange}&symbol=${symbol}`, {
          headers: { 'X-API-Key': API_KEY },
        });
        const data = await res.json();
        const bids = (data.bids || data?.data?.bids || []).slice(0, 15);
        const asks = (data.asks || data?.data?.asks || []).slice(0, 15);
        if (active) setOrderbook({ bids, asks });
      } catch (e) {
        console.warn('Orderbook error', e);
      }
    };
    fetchBook();
    const interval = setInterval(fetchBook, 2000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [symbol, exchange]);

  const biasTotal = (stats.lb || 0) + (stats.ls || 0);
  const longRatio = biasTotal === 0 ? 0.5 : (stats.lb || 0) / biasTotal;

  const buySellTotal = (stats.vb || 0) + (stats.vs || 0);
  const buyRatio = buySellTotal === 0 ? 0.5 : (stats.vb || 0) / buySellTotal;

  const priceScale = priceAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] });

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.headerRow}>
          <Text onPress={() => router.back()} style={styles.back}>
            ◀ BACK
          </Text>
          <Text style={styles.symbol}>{symbol}</Text>
        </View>

        <Animated.Text style={[styles.price, { transform: [{ scale: priceScale }] }]}>${formatNumber(stats.mp, 2)}</Animated.Text>

        <View style={styles.metricsRow}>
          <View style={styles.metricCard}>
            <Text style={styles.metricLabel}>Funding Rate</Text>
            <Text style={styles.metricValue}>{formatPct(stats.fr, 4)}</Text>
          </View>
          <View style={styles.metricCard}>
            <Text style={styles.metricLabel}>Long Bias</Text>
            <Text style={styles.metricValue}>{formatNumber(stats.lb, 2)}</Text>
          </View>
          <View style={styles.metricCard}>
            <Text style={styles.metricLabel}>Short Bias</Text>
            <Text style={styles.metricValue}>{formatNumber(stats.ls, 2)}</Text>
          </View>
        </View>

        <View style={styles.gaugeBlock}>
          <Text style={styles.sectionTitle}>Long / Short Bias</Text>
          <View style={styles.gaugeBar}>
            <View style={[styles.gaugeLong, { flex: longRatio }]} />
            <View style={[styles.gaugeShort, { flex: 1 - longRatio }]} />
          </View>
        </View>

        <View style={styles.gaugeBlock}>
          <Text style={styles.sectionTitle}>Buy vs Sell Volume</Text>
          <View style={styles.gaugeBar}>
            <View style={[styles.gaugeLong, { flex: buyRatio }]} />
            <View style={[styles.gaugeShort, { flex: 1 - buyRatio }]} />
          </View>
          <View style={styles.splitRow}>
            <Text style={styles.metricValue}>Buy {formatNumber(stats.vb, 0)}</Text>
            <Text style={styles.metricValue}>Sell {formatNumber(stats.vs, 0)}</Text>
          </View>
        </View>

        <View style={styles.deltaTicker}>
          <Text style={styles.sectionTitle}>Cumulative Delta</Text>
          <Text style={[styles.deltaValue, cumulativeDelta >= 0 ? styles.pos : styles.neg]}>
            {formatNumber(cumulativeDelta, 0)}
          </Text>
        </View>

        <View style={styles.orderbook}>
          <Text style={styles.sectionTitle}>Order Book (Top 15)</Text>
          <View style={styles.orderbookRow}>
            <View style={styles.orderCol}>
              <Text style={styles.orderHeader}>Bids</Text>
              {orderbook.bids.map((b, idx) => (
                <Text key={`b-${idx}`} style={[styles.orderText, styles.pos]}>
                  {formatNumber(b[0], 2)}  ·  {formatNumber(b[1], 2)}
                </Text>
              ))}
            </View>
            <View style={styles.orderCol}>
              <Text style={styles.orderHeader}>Asks</Text>
              {orderbook.asks.map((a, idx) => (
                <Text key={`a-${idx}`} style={[styles.orderText, styles.neg]}>
                  {formatNumber(a[0], 2)}  ·  {formatNumber(a[1], 2)}
                </Text>
              ))}
            </View>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0a0a0a' },
  container: { padding: 16, gap: 16 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  back: {
    color: '#4f6bff',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 12,
  },
  symbol: {
    color: '#dfe6e9',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 16,
  },
  price: {
    color: '#dfe6e9',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 40,
    textAlign: 'center',
  },
  metricsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  metricCard: {
    flex: 1,
    padding: 12,
    backgroundColor: '#111',
    borderRadius: 8,
  },
  metricLabel: {
    color: '#667',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 11,
  },
  metricValue: {
    color: '#dfe6e9',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 14,
    marginTop: 6,
  },
  gaugeBlock: {
    gap: 8,
  },
  sectionTitle: {
    color: '#9fb3c8',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 12,
  },
  gaugeBar: {
    flexDirection: 'row',
    height: 10,
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: '#1c1c1c',
  },
  gaugeLong: {
    backgroundColor: '#00ff9c',
  },
  gaugeShort: {
    backgroundColor: '#ff5c7c',
  },
  splitRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  deltaTicker: {
    padding: 12,
    backgroundColor: '#111',
    borderRadius: 8,
  },
  deltaValue: {
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 18,
    marginTop: 6,
  },
  orderbook: {
    padding: 12,
    backgroundColor: '#111',
    borderRadius: 8,
    gap: 10,
  },
  orderbookRow: {
    flexDirection: 'row',
    gap: 12,
  },
  orderCol: {
    flex: 1,
  },
  orderHeader: {
    color: '#667',
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 11,
    marginBottom: 6,
  },
  orderText: {
    fontFamily: 'SpaceMono_400Regular',
    fontSize: 11,
    marginBottom: 4,
  },
  pos: { color: '#00ff9c' },
  neg: { color: '#ff5c7c' },
});
