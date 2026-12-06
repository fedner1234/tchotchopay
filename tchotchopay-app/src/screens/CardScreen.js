import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, Image, StyleSheet, ScrollView, TouchableOpacity,
  ActivityIndicator, Alert, Share, Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Polygon, Rect, Path } from 'react-native-svg';
import * as Clipboard from 'expo-clipboard';
import { useAuth } from '../context/AuthContext';
import { getCardStatus, createCard } from '../services/api';
import { COLORS } from '../theme/colors';
import { ScreenHeader, DISPLAY_FONT } from '../components/DesignKit';

// Designer screen 23 — Virtual card: card visual, Copy · Share · Learn, status row.

function Chip() {
  return (
    <Svg width={50} height={38} viewBox="0 0 50 38">
      <Rect x="1" y="1" width="48" height="36" rx="7" fill="#E9C25A" stroke="#9A7A22" strokeWidth="1.5" />
      <Path d="M1 13h14M1 25h14M35 13h14M35 25h14M15 1v36M35 1v36M15 19h20" stroke="#9A7A22" strokeWidth="1.5" fill="none" />
    </Svg>
  );
}

function CardFace({ lastFour, holder }) {
  return (
    <View style={styles.cardOuter}>
      <LinearGradient colors={['#FFFFFF', '#FBF3E6', '#F3E4CA']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.cardInner}>
        {/* blue crystal facets, right side */}
        <Svg style={StyleSheet.absoluteFill} viewBox="0 0 340 214" preserveAspectRatio="none">
          <Polygon points="215,0 255,0 238,70" fill="#1F5FD0" />
          <Polygon points="255,0 300,0 270,40" fill="#3D8BEA" />
          <Polygon points="305,0 340,0 340,60 300,48" fill="#1A4FC0" />
          <Polygon points="232,90 300,52 340,66 340,110 262,104" fill="#4FA3F0" />
          <Polygon points="268,112 340,118 340,214 250,214" fill="#2B6FDC" />
          <Polygon points="220,214 262,140 250,214" fill="#1A4FC0" />
          <Polygon points="300,150 340,128 340,175" fill="#6CB6F5" />
        </Svg>
        <View style={styles.brandRow}>
          <Image source={require('../../assets/t-mark.png')} style={styles.brandLogo} resizeMode="contain" />
          <Text style={styles.brandText}>Tchotcho <Text style={{ color: COLORS.blue }}>Pay</Text></Text>
        </View>
        <View style={{ marginTop: 22 }}><Chip /></View>
        <Text style={styles.cardNumber}>••••  ••••  ••••  {lastFour || '••••'}</Text>
        <View style={styles.cardBottom}>
          <Text style={styles.cardHolder} numberOfLines={1}>{holder}</Text>
          <Text style={styles.visa}>VISA</Text>
        </View>
      </LinearGradient>
    </View>
  );
}

export default function CardScreen({ navigation }) {
  const { user } = useAuth();
  const [card, setCard]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const holder = (user?.full_name || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || 'CARD HOLDER').toUpperCase();

  const load = useCallback(async () => {
    try {
      const res = await getCardStatus();
      setCard(res.data?.hasCard ? res.data.card : null);
    } catch (_) {
      setCard(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const issue = async () => {
    setCreating(true);
    try {
      const res = await createCard();
      setCard(res.data?.card || null);
    } catch (err) {
      Alert.alert('Card', err.response?.data?.error || 'Could not create your card. Please try again.');
    } finally {
      setCreating(false);
    }
  };

  const copy = async () => {
    if (!card?.last_four) return;
    await Clipboard.setStringAsync(card.last_four);
    Alert.alert('Copied', `Card ending in ${card.last_four} copied.`);
  };
  const share = () => Share.share({ message: 'I spend my digital dollars anywhere Visa is accepted with TchotchoPay. https://tchotchopay.com/card.html' });
  const learn = () => Linking.openURL('https://tchotchopay.com/card.html');

  const state = card?.state;
  const statusTitle = !card ? 'No card yet' : state === 'OPEN' ? 'Card active' : state === 'PAUSED' ? 'Card frozen' : 'Card closed';
  const statusSub = !card
    ? 'Get a free virtual Visa card in seconds'
    : card.spend_limit
      ? `Limit $${(card.spend_limit / 100).toFixed(2)}${({ TRANSACTION: ' per purchase', MONTHLY: ' per month', ANNUALLY: ' per year', FOREVER: ' total' })[card.spend_limit_duration] || ''}`
      : 'Ready to use online';

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <ScreenHeader title="Virtual card" onBack={() => navigation.goBack()} />
        <Text style={styles.sub}>Spend USD anywhere Visa is accepted</Text>

        {loading ? (
          <ActivityIndicator color={COLORS.navy} size="large" style={{ marginTop: 60 }} />
        ) : (
          <>
            <CardFace lastFour={card?.last_four} holder={holder} />
            <Text style={styles.hint}>{card ? `Card ending in ${card.last_four}` : 'Your card will look like this'}</Text>

            {card ? (
              <View style={styles.btnRow}>
                {[['Copy', copy], ['Share', share], ['Learn', learn]].map(([label, fn]) => (
                  <TouchableOpacity key={label} style={styles.btn} onPress={fn} activeOpacity={0.8}>
                    <Text style={styles.btnText}>{label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : (
              <TouchableOpacity style={styles.primary} onPress={issue} disabled={creating} activeOpacity={0.85}>
                {creating ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Get my virtual card</Text>}
              </TouchableOpacity>
            )}

            <View style={styles.status}>
              <Text style={styles.statusTitle}>{statusTitle}</Text>
              <Text style={styles.statusSub}>{statusSub}</Text>
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.cream },
  sub: { fontSize: 14, color: COLORS.textMid, marginHorizontal: 28, marginBottom: 14 },

  cardOuter: {
    marginHorizontal: 22, borderRadius: 18, borderWidth: 1.5, borderColor: '#1B2A55', overflow: 'hidden',
    aspectRatio: 1.586,
    shadowColor: '#011240', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.15, shadowRadius: 14, elevation: 6,
  },
  cardInner: { flex: 1, padding: 18 },
  brandRow: { flexDirection: 'row', alignItems: 'center' },
  brandLogo: { width: 30, height: 30, marginRight: 6 },
  brandText: { fontSize: 20, color: COLORS.navy, ...DISPLAY_FONT },
  cardNumber: { fontSize: 19, fontWeight: '800', color: COLORS.navy, letterSpacing: 1, marginTop: 14 },
  cardBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, paddingRight: 4 },
  cardHolder: { flex: 1, fontSize: 15, fontWeight: '800', color: COLORS.navy, letterSpacing: 0.3 },
  visa: { fontSize: 20, fontWeight: '900', fontStyle: 'italic', color: '#FFFFFF', letterSpacing: 0.5 },
  hint: { textAlign: 'center', fontSize: 13, color: COLORS.textMid, marginTop: 12, marginBottom: 16 },

  btnRow: { flexDirection: 'row', gap: 10, marginHorizontal: 16 },
  btn: {
    flex: 1, height: 54, borderRadius: 18, backgroundColor: COLORS.white,
    borderWidth: 1, borderColor: COLORS.border, alignItems: 'center', justifyContent: 'center',
  },
  btnText: { fontSize: 16, fontWeight: '700', color: COLORS.navy },
  primary: { marginHorizontal: 16, height: 54, borderRadius: 18, backgroundColor: COLORS.navy, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },

  status: {
    marginHorizontal: 16, marginTop: 12, padding: 18, borderRadius: 20,
    backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.border,
  },
  statusTitle: { fontSize: 19, fontWeight: '800', color: COLORS.navy },
  statusSub: { fontSize: 13.5, color: COLORS.textMid, marginTop: 3 },
});
