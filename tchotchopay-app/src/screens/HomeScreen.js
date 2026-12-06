import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  RefreshControl, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { useLang } from '../context/LangContext';
import { getWallet, getExchangeRates } from '../services/api';
import { COLORS } from '../theme/colors';
import { Icon, BalanceCard, CardButton, SectionLabel, DISPLAY_FONT } from '../components/DesignKit';

// Designer screen — Home: greeting, USD balance card, quick actions, live rate, recent.

const CARD_ACTIONS = [
  { label: 'Send',     go: (n) => n.navigate('Send') },
  { label: 'Add',      go: (n) => n.navigate('Wallet', { openAddFunds: true }) },
  { label: 'Receive',  go: (n) => n.navigate('Wallet', { openReceive: true }) },
  { label: 'Cash Out', go: (n) => n.navigate('Wallet', { openCashOut: true }) },
];

const QUICK_ACTIONS = [
  { label: 'Send',   icon: 'plane', screen: 'Send' },
  { label: 'Market', icon: 'cart',  screen: 'Marketplace' },
  { label: 'Top-Up', icon: 'cards', screen: 'TopUp' },
  { label: 'QR Pay', icon: 'qr',    screen: 'QRPay' },
];

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const AVATAR_COLORS = ['#F2C230', '#F27C6B', '#2E8B74', '#5B8DEF', '#C4A035'];

function displayName(user) {
  if (!user) return '';
  if (user.firstName) return [user.firstName, user.lastName].filter(Boolean).join(' ').split(' ')[0];
  if (user.full_name) return user.full_name.trim().split(' ')[0];
  return '';
}

function initials(name) {
  return (name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
}

function fmtTime(d) {
  const date = new Date(d);
  if (isNaN(date)) return String(d || '');
  const now = new Date();
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (date.toDateString() === now.toDateString()) return `Today · ${hm}`;
  if (date.toDateString() === yest.toDateString()) return `Yesterday · ${hm}`;
  return `${date.getDate()} ${MONTHS[date.getMonth()].charAt(0)}${MONTHS[date.getMonth()].slice(1).toLowerCase()} · ${hm}`;
}

export default function HomeScreen({ navigation }) {
  const { user } = useAuth();
  const { t }    = useLang();
  const [wallet, setWallet]         = useState(null);
  const [htgRate, setHtgRate]       = useState(null);
  const [rateError, setRateError]   = useState(false);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const name  = displayName(user);
  const today = new Date();
  const dateLine = `BONJOU · ${today.getDate()} ${MONTHS[today.getMonth()]} ${today.getFullYear()}`;

  const load = useCallback(async () => {
    const [wResult, rResult] = await Promise.allSettled([getWallet(user?.circle_wallet_id), getExchangeRates()]);
    if (wResult.status === 'fulfilled') setWallet(wResult.value.data);
    // Live rate only — never show a made-up number
    const r = rResult.status === 'fulfilled'
      ? (rResult.value.data?.data?.rates ?? rResult.value.data?.rates ?? rResult.value.data)
      : null;
    const htg = parseFloat(r?.HTG ?? r?.htg);
    if (htg > 0) { setHtgRate(htg); setRateError(false); } else { setRateError(true); }
    setLoading(false);
    setRefreshing(false);
  }, [user?.circle_wallet_id]);

  useEffect(() => { load(); }, [load]);
  // Refresh the live rate every 60 seconds while Home is open
  useEffect(() => {
    const id = setInterval(load, 60000);
    return () => clearInterval(id);
  }, [load]);
  const onRefresh = () => { setRefreshing(true); load(); };

  const balance = parseFloat(wallet?.balance ?? user?.usdc_balance ?? 0) || 0;
  const txList  = (wallet?.transactions || []).slice(0, 3);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={COLORS.gold} />}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 32 }}
      >
        {/* ── Greeting + avatar ── */}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.dateLine}>{dateLine}</Text>
            <Text style={styles.name} numberOfLines={1}>{name || 'Byenvini'}</Text>
          </View>
          <TouchableOpacity style={styles.avatar} onPress={() => navigation.navigate('Profile')} activeOpacity={0.8}>
            <Text style={styles.avatarText}>{initials(name || 'T P')}</Text>
          </TouchableOpacity>
        </View>

        {/* ── USD balance card ── */}
        <BalanceCard style={styles.card}>
          <Text style={styles.cardLabel}>USD BALANCE</Text>
          {loading
            ? <ActivityIndicator color="#fff" size="large" style={{ alignSelf: 'flex-start', marginVertical: 8 }} />
            : <Text style={styles.cardAmount}>${balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</Text>}
          <Text style={styles.cardSub}>
            {htgRate ? `≈ ${Math.round(balance * htgRate).toLocaleString('en-US')} HTG · live` : ' '}
          </Text>
          <View style={styles.cardActions}>
            {CARD_ACTIONS.map((a) => <CardButton key={a.label} label={a.label} onPress={() => a.go(navigation)} />)}
          </View>
        </BalanceCard>

        {/* ── Quick actions ── */}
        <SectionLabel>QUICK ACTIONS</SectionLabel>
        <View style={styles.quickRow}>
          {QUICK_ACTIONS.map((a) => (
            <TouchableOpacity key={a.label} style={styles.quick} onPress={() => navigation.navigate(a.screen)} activeOpacity={0.8}>
              <View style={styles.quickIcon}>
                <Icon name={a.icon} size={22} color={COLORS.navy} />
              </View>
              <Text style={styles.quickLabel}>{a.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* ── Live rate ── */}
        <View style={styles.rate}>
          <View style={[styles.liveDot, rateError && { backgroundColor: '#C9C2B5', borderColor: '#E5E0D6' }]} />
          <View style={{ flex: 1, alignItems: 'center' }}>
            <Text style={styles.rateText}>
              {htgRate ? `$1 USD = ${htgRate.toFixed(2)} HTG` : rateError ? 'Live rate unavailable' : 'Loading live rate…'}
            </Text>
            <Text style={styles.rateSub}>{rateError && !htgRate ? 'Pull down to try again' : 'Live rate · no hidden fees'}</Text>
          </View>
          <View style={{ width: 22 }} />
        </View>

        {/* ── Recent ── */}
        <SectionLabel right="See all" onRightPress={() => navigation.navigate('Wallet')}>RECENT</SectionLabel>
        <View style={styles.txCard}>
          {txList.map((tx, i) => {
            const isOut = tx.type === 'send' || tx.direction === 'out';
            const amt   = Math.abs(parseFloat(tx.amount) || 0);
            const who   = tx.counterparty || tx.name || tx.description || 'Transfer';
            const sub   = [fmtTime(tx.date || tx.created_at), tx.method].filter(Boolean).join(' · ');
            return (
              <View key={tx.id || i} style={[styles.txRow, i < txList.length - 1 && styles.txDivider]}>
                <View style={[styles.txAvatar, { backgroundColor: AVATAR_COLORS[i % AVATAR_COLORS.length] }]}>
                  <Text style={styles.txAvatarText}>{initials(who)}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.txName} numberOfLines={1}>{who}</Text>
                  <Text style={styles.txDate}>{sub}</Text>
                </View>
                <Text style={[styles.txAmount, { color: isOut ? '#C0392B' : '#1E8C4E' }]}>
                  {isOut ? '−' : '+'}${amt % 1 ? amt.toFixed(2) : amt.toFixed(0)}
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

  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 12 },
  dateLine: { fontSize: 12.5, color: COLORS.textMid, letterSpacing: 0.3 },
  name: { fontSize: 30, color: COLORS.navy, marginTop: 2, ...DISPLAY_FONT },
  avatar: {
    width: 56, height: 56, borderRadius: 28, backgroundColor: COLORS.navy,
    borderWidth: 2.5, borderColor: COLORS.gold, alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { color: '#E2C86A', fontSize: 18, fontWeight: '800' },

  card: { marginHorizontal: 16, marginBottom: 18 },
  cardLabel: { color: '#D9B44A', fontSize: 12.5, fontWeight: '600', letterSpacing: 0.6 },
  cardAmount: { color: '#FFFFFF', fontSize: 36, fontWeight: '800', marginTop: 4 },
  cardSub: { color: 'rgba(255,255,255,0.8)', fontSize: 14, marginTop: 2, marginBottom: 16 },
  cardActions: { flexDirection: 'row', gap: 8 },

  quickRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginBottom: 10 },
  quick: {
    flex: 1, alignItems: 'center', paddingVertical: 12, borderRadius: 18,
    backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.border,
  },
  quickIcon: {
    width: 44, height: 40, borderRadius: 11, borderWidth: 1.5, borderColor: COLORS.gold,
    backgroundColor: '#FFF7ED', alignItems: 'center', justifyContent: 'center', marginBottom: 8,
  },
  quickLabel: { fontSize: 13, fontWeight: '700', color: COLORS.navy },

  rate: {
    flexDirection: 'row', alignItems: 'center', marginHorizontal: 16, marginBottom: 22,
    paddingVertical: 10, paddingHorizontal: 18, borderRadius: 16,
    backgroundColor: COLORS.white, borderWidth: 1.5, borderColor: COLORS.gold,
  },
  liveDot: {
    width: 22, height: 22, borderRadius: 11, backgroundColor: '#1E8C4E',
    borderWidth: 4, borderColor: '#CDEBD8',
  },
  rateText: { fontSize: 18, fontWeight: '800', color: COLORS.navy },
  rateSub: { fontSize: 12.5, color: COLORS.gold, marginTop: 2 },

  txCard: {
    marginHorizontal: 16, borderRadius: 20, paddingHorizontal: 14,
    backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.border,
  },
  txRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12 },
  txDivider: { borderBottomWidth: 1, borderBottomColor: '#EFE6D6' },
  txAvatar: {
    width: 46, height: 46, borderRadius: 23, marginRight: 12,
    alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#FFFFFF',
  },
  txAvatarText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  txName: { fontSize: 18, fontWeight: '700', color: COLORS.navy },
  txDate: { fontSize: 13, color: COLORS.textMid, marginTop: 2 },
  txAmount: { fontSize: 18, fontWeight: '800' },
  emptyTx: { alignItems: 'center', paddingVertical: 28 },
  emptyTxText: { color: COLORS.textMid, fontSize: 14 },
  emptyTxLink: { color: COLORS.gold, fontSize: 14, fontWeight: '700', marginTop: 8 },
});
