import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS } from '../theme/colors';
import { ScreenHeader, BalanceCard, SectionLabel, ListCard } from '../components/DesignKit';

// Designer screen 24 — Plus Vault (digital dollar savings).
// The savings product is not live yet: balance shows $0.00 and the buttons say "coming soon".
// When the backend is ready, pass the real vault balance / monthly earnings here.
const APY = 4.5;
const GROWTH_BARS = [0.28, 0.42, 0.34, 0.6, 0.78, 1];

export default function VaultScreen({ navigation }) {
  const vaultBalance = 0;
  const earnedThisMonth = 0;

  const soon = () => Alert.alert('Plus Vault', 'Plus Vault savings are coming soon. We will let you know as soon as you can deposit.');

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <ScreenHeader title="Plus Vault" onBack={() => navigation.goBack()} right="Circle" />

        <BalanceCard style={styles.card}>
          <Text style={styles.cardLabel}>{APY}% APY · 1 USD = $1</Text>
          <Text style={styles.amount}>${vaultBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}</Text>
          <Text style={styles.earned}>+${earnedThisMonth.toFixed(2)} this month</Text>
          <View style={styles.bars}>
            {GROWTH_BARS.map((h, i) => (
              <View key={i} style={[styles.bar, { height: 14 + h * 46, backgroundColor: i < 3 ? '#2B63D9' : '#5AAEF2' }]} />
            ))}
          </View>
        </BalanceCard>

        <SectionLabel>VS HOLDING GOURDES</SectionLabel>
        <ListCard
          style={{ marginHorizontal: 16 }}
          rows={[
            { label: 'Gourde / year', value: '−20%', color: '#C0392B' },
            { label: 'Cash at home',  value: '0%' },
            { label: 'USD Plus',      value: `+${APY}%`, color: '#1E8C4E' },
          ]}
        />

        <View style={styles.btnRow}>
          <TouchableOpacity style={styles.withdraw} onPress={soon} activeOpacity={0.8}>
            <Text style={styles.withdrawText}>Withdraw</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.deposit} onPress={soon} activeOpacity={0.85}>
            <Text style={styles.depositText}>Deposit</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.cream },
  card: { marginHorizontal: 16, marginBottom: 22 },
  cardLabel: { color: '#D9B44A', fontSize: 13, fontWeight: '600' },
  amount: { color: '#FFFFFF', fontSize: 34, fontWeight: '800', marginTop: 6 },
  earned: { color: 'rgba(255,255,255,0.8)', fontSize: 14, marginTop: 4 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, alignSelf: 'flex-end', marginTop: -8, height: 62 },
  bar: { width: 24, borderRadius: 5 },

  btnRow: { flexDirection: 'row', gap: 14, marginHorizontal: 16, marginTop: 14 },
  withdraw: {
    flex: 1, height: 54, borderRadius: 18, backgroundColor: COLORS.white,
    borderWidth: 1, borderColor: COLORS.border, alignItems: 'center', justifyContent: 'center',
  },
  withdrawText: { fontSize: 17, fontWeight: '800', color: COLORS.navy },
  deposit: { flex: 1, height: 54, borderRadius: 18, backgroundColor: COLORS.gold, alignItems: 'center', justifyContent: 'center' },
  depositText: { fontSize: 17, fontWeight: '800', color: COLORS.navy },
});
