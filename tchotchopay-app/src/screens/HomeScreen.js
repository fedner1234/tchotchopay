import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  RefreshControl, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
// LinearGradient available for card visual
import { useAuth } from '../context/AuthContext';
import { useLang } from '../context/LangContext';
import { getWallet, getExchangeRates } from '../services/api';
import { COLORS } from '../theme/colors';

const QUICK_ACTIONS = [
  { label: 'Send',      icon: '💸', screen: 'Send' },
  { label: 'Add',       icon: '➕', screen: 'Wallet' },
  { label: 'Receive',   icon: '📲', screen: 'Wallet' },
  { label: 'Cash Out',  icon: '🏦', screen: 'Wallet' },
];

const MORE_ACTIONS = [
  { label: 'Top Up',     icon: '📱', screen: 'TopUp',       bg: '#EEF4FF' },
  { label: 'Market',     icon: '🛒', screen: 'Marketplace', bg: '#FFF3E0' },
  { label: 'QR Pay',     icon: '📷', screen: 'QRPay',       bg: '#F0FDF4' },
  { label: 'History',    icon: '📋', screen: 'Wallet',      bg: '#FDF4FF' },
];

const SAMPLE_TXS = [
  { emoji: '📥', description: 'Received from Pierre',    type: 'receive', amount: 100,  date: 'Today, 10:34 AM' },
  { emoji: '📤', description: 'Sent to Marie',           type: 'send',    amount: 50,   date: 'Yesterday, 2:30 PM' },
  { emoji: '📲', description: 'Digicel Top-Up',          type: 'send',    amount: 10,   date: 'Dec 4, 10:15 AM' },
  { emoji: '🏦', description: 'Bank Transfer',           type: 'receive', amount: 500,  date: 'Dec 3, 9:00 AM' },
  { emoji: '🛒', description: 'Marketplace — Groceries', type: 'send',    amount: 32.5, date: 'Dec 2, 6:45 PM' },
];

function getFirstName(user) {
  if (!user) return '';
  if (user.firstName) return user.firstName;
  if (user.full_name) return user.full_name.trim().split(' ')[0];
  return '';
}

function getGreeting() {
  const h = new Date().getHours();
  if (h >= 5  && h < 12) return 'Good morning';
  if (h >= 12 && h < 18) return 'Good afternoon';
  if (h >= 18 && h < 22) return 'Good evening';
  return 'Good night';
}

export default function HomeScreen({ navigation }) {
  const { user } = useAuth();
  const { t }    = useLang();
  const [wallet, setWallet]       = useState(null);
  const [rates, setRates]         = useState(null);
  const [loading, setLoading]     = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const firstName = getFirstName(user);
  const greeting  = getGreeting();

  const load = useCallback(async () => {
    const [wResult, rResult] = await Promise.allSettled([getWallet(), getExchangeRates()]);
    if (wResult.status === 'fulfilled') setWallet(wResult.value.data);
    if (rResult.status === 'fulfilled') {
      const r = rResult.value.data?.data?.rates ?? rResult.value.data?.rates ?? rResult.value.data;
      const htg = r?.HTG ?? r?.htg ?? null;
      if (htg) setRates({ HTG: parseFloat(htg) });
    } else {
      setRates({ HTG: 132.5 });
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(); }, [load]);
  const onRefresh = () => { setRefreshing(true); load(); };

  const balance = parseFloat(wallet?.balance ?? 0) || 0;
  const htgRate = rates?.HTG ?? null;
  const txList  = wallet?.transactions?.length > 0 ? wallet.transactions.slice(0, 5) : SAMPLE_TXS;

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={COLORS.gold} />}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 32 }}
      >
        {/* ── Header ── */}
        <View style={styles.header}>
          <View>
            <Text style={styles.greeting}>{greeting}{firstName ? `, ${firstName}` : ''} 👋</Text>
            <Text style={styles.subGreeting}>TchotchoPay · Money for the Caribbean</Text>
          </View>
          <TouchableOpacity style={styles.notifBtn}>
            <Text style={{ fontSize: 20 }}>🔔</Text>
          </TouchableOpacity>
        </View>

        {/* ── Virtual Card ── */}
        <LinearGradient
          colors={['#1557D6', '#011240']}
          style={styles.balanceCard}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
        >
          <View style={styles.dec1} />
          <View style={styles.dec2} />

          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <Text style={styles.balanceLabel}>TchotchoPay</Text>
            <Text style={{ color: 'rgba(255,255,255,0.4)', fontSize: 13, letterSpacing: 2 }}>▪▪▪▪</Text>
          </View>

          {loading
            ? <ActivityIndicator color="#fff" size="large" style={{ marginVertical: 6 }} />
            : <Text style={styles.balanceAmount}>${balance.toFixed(2)}</Text>
          }
          {htgRate && (
            <Text style={styles.balanceSub}>≈ {(balance * htgRate).toLocaleString()} HTG</Text>
          )}

          {/* 4 card action buttons */}
          <View style={styles.cardActions}>
            {QUICK_ACTIONS.map((a) => (
              <TouchableOpacity
                key={a.label}
                style={styles.cardBtn}
                onPress={() => navigation.navigate(a.screen)}
              >
                <Text style={styles.cardBtnIcon}>{a.icon}</Text>
                <Text style={styles.cardBtnLabel}>{a.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </LinearGradient>

        {/* ── Live Rate Banner ── */}
        <View style={styles.rateBanner}>
          <Text style={styles.rateEmoji}>💱</Text>
          <View>
            <Text style={styles.rateText}>
              {htgRate ? `$1 USD = ${htgRate.toFixed(2)} HTG` : 'Loading live rate…'}
            </Text>
            <Text style={styles.rateSub}>Live exchange rate · Updated now</Text>
          </View>
        </View>

        {/* ── More Actions ── */}
        <Text style={styles.sectionTitle}>Quick Actions</Text>
        <View style={styles.moreGrid}>
          {MORE_ACTIONS.map((a) => (
            <TouchableOpacity
              key={a.label}
              style={[styles.moreCard, { backgroundColor: a.bg }]}
              onPress={() => navigation.navigate(a.screen)}
              activeOpacity={0.75}
            >
              <Text style={styles.moreIcon}>{a.icon}</Text>
              <Text style={styles.moreLabel}>{a.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* ── Recent Activity ── */}
        <Text style={styles.sectionTitle}>Recent Activity</Text>
        <View style={styles.txCard}>
          {txList.map((tx, i) => {
            const isApi = !!wallet?.transactions?.length;
            const isOut = tx.type === 'send';
            const amt   = parseFloat(tx.amount) || 0;
            const desc  = tx.description || 'Transfer';
            const date  = isApi && tx.date ? new Date(tx.date).toLocaleDateString() : tx.date;
            const emoji = isApi ? (isOut ? '📤' : '📥') : tx.emoji;

            return (
              <View key={i} style={[styles.txRow, i < txList.length - 1 && styles.txDivider]}>
                <View style={[styles.txAvatar, { backgroundColor: isOut ? '#FEE2E2' : '#D1FAE5' }]}>
                  <Text style={{ fontSize: 17 }}>{emoji}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.txName}>{desc}</Text>
                  <Text style={styles.txDate}>{date}</Text>
                </View>
                <Text style={[styles.txAmount, isOut ? styles.txOut : styles.txIn]}>
                  {isOut ? '−' : '+'}${amt.toFixed(2)}
                </Text>
              </View>
            );
          })}
          {txList.length === 0 && (
            <View style={styles.emptyTx}>
              <Text style={styles.emptyTxText}>No transactions yet</Text>
              <TouchableOpacity onPress={() => navigation.navigate('Send')}>
                <Text style={styles.emptyTxLink}>Send your first payment →</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.cream },

  // Header
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12,
  },
  greeting: { fontSize: 17, fontWeight: '800', color: COLORS.navy },
  subGreeting: { fontSize: 11, color: COLORS.textMid, marginTop: 2 },
  notifBtn: {
    width: 40, height: 40, borderRadius: 12,
    backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.border,
    alignItems: 'center', justifyContent: 'center',
  },

  // Balance card (virtual card style)
  balanceCard: {
    marginHorizontal: 16, borderRadius: 24, padding: 22,
    overflow: 'hidden', position: 'relative',
    shadowColor: '#1557D6', shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.35, shadowRadius: 24, elevation: 10,
    marginBottom: 16,
  },
  dec1: { position: 'absolute', top: -50, right: -50, width: 180, height: 180, borderRadius: 90, backgroundColor: 'rgba(255,255,255,0.07)' },
  dec2: { position: 'absolute', bottom: -60, left: -30, width: 200, height: 200, borderRadius: 100, backgroundColor: 'rgba(196,160,53,0.1)' },
  balanceLabel: { color: 'rgba(255,255,255,0.65)', fontSize: 12, fontWeight: '600', letterSpacing: 0.5, marginBottom: 4 },
  balanceAmount: { color: '#fff', fontSize: 46, fontWeight: '800', letterSpacing: -1, marginBottom: 4 },
  balanceSub: { color: 'rgba(255,255,255,0.55)', fontSize: 12, marginBottom: 24 },
  cardActions: { flexDirection: 'row', gap: 8 },
  cardBtn: {
    flex: 1, alignItems: 'center', paddingVertical: 11,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)',
  },
  cardBtnIcon: { fontSize: 18, marginBottom: 3 },
  cardBtnLabel: { color: '#fff', fontSize: 10, fontWeight: '700' },

  // Rate banner
  rateBanner: {
    marginHorizontal: 16, borderRadius: 14,
    backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.border,
    padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12,
    marginBottom: 24,
    shadowColor: '#000', shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04, shadowRadius: 8, elevation: 2,
  },
  rateEmoji: { fontSize: 22 },
  rateText: { fontSize: 15, fontWeight: '800', color: COLORS.navy },
  rateSub: { fontSize: 11, color: COLORS.textMid, marginTop: 1 },

  // More actions grid
  sectionTitle: {
    fontSize: 15, fontWeight: '800', color: COLORS.navy,
    marginHorizontal: 20, marginBottom: 12,
  },
  moreGrid: { flexDirection: 'row', paddingHorizontal: 16, gap: 10, marginBottom: 24 },
  moreCard: {
    flex: 1, alignItems: 'center', paddingVertical: 16,
    borderRadius: 16, borderWidth: 1, borderColor: COLORS.border,
  },
  moreIcon: { fontSize: 24, marginBottom: 6 },
  moreLabel: { fontSize: 11, fontWeight: '700', color: COLORS.navy },

  // Transactions
  txCard: {
    marginHorizontal: 16, borderRadius: 16,
    backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.border,
    overflow: 'hidden',
  },
  txRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14 },
  txDivider: { borderBottomWidth: 1, borderBottomColor: COLORS.border },
  txAvatar: { width: 42, height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  txName: { fontSize: 13, fontWeight: '600', color: COLORS.navy },
  txDate: { fontSize: 11, color: COLORS.textMid, marginTop: 2 },
  txAmount: { fontSize: 14, fontWeight: '700' },
  txOut: { color: '#EF4444' },
  txIn:  { color: '#10B981' },
  emptyTx: { alignItems: 'center', paddingVertical: 32 },
  emptyTxText: { color: COLORS.textMid, fontSize: 14 },
  emptyTxLink: { color: COLORS.gold, fontSize: 14, fontWeight: '700', marginTop: 8 },
});
