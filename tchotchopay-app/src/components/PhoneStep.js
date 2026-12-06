import React, { useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Modal, ActivityIndicator, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { sendOtp, verifyOtp } from '../services/api';
import { COLORS } from '../theme/colors';
import { Icon, Flag, ScreenHeader, StepBars } from './DesignKit';

// Designer screen 03 — "Mobile" (sign-up step 1/4): country row, number field,
// Send code, number keypad. Step 2/4 is the 6-digit code on the same keypad.

export const COUNTRIES = [
  { code: 'us', name: 'United States',      dial: '+1' },
  { code: 'ht', name: 'Haiti',              dial: '+509' },
  { code: 'ca', name: 'Canada',             dial: '+1' },
  { code: 'fr', name: 'France',             dial: '+33' },
  { code: 'do', name: 'Dominican Republic', dial: '+1' },
];

function formatLocal(digits, dial) {
  if (dial === '+1') return [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6, 10)].filter(Boolean).join(' ');
  if (dial === '+509') return [digits.slice(0, 4), digits.slice(4, 8)].filter(Boolean).join(' ');
  return digits.replace(/(\d{1,2})(?=(\d{2})+$)/g, '$1 ');
}
const NEEDED = { '+1': 10, '+509': 8, '+33': 9 };

function Keypad({ onKey }) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];
  return (
    <View style={styles.keypad}>
      {keys.map((k, i) => (
        k === '' ? <View key={i} style={[styles.key, styles.keyBlank]} /> : (
          <TouchableOpacity key={i} style={styles.key} onPress={() => onKey(k)} activeOpacity={0.6}>
            {k === 'del' ? <Icon name="backspace" size={26} color={COLORS.navy} strokeWidth={1.6} /> : <Text style={styles.keyText}>{k}</Text>}
          </TouchableOpacity>
        )
      ))}
    </View>
  );
}

export default function PhoneStep({ onBack, onVerified }) {
  const [stage, setStage]     = useState('phone'); // 'phone' | 'code'
  const [country, setCountry] = useState(COUNTRIES[0]);
  const [picker, setPicker]   = useState(false);
  const [digits, setDigits]   = useState('');
  const [code, setCode]       = useState('');
  const [busy, setBusy]       = useState(false);

  const fullPhone = `${country.dial}${digits}`;
  const need = NEEDED[country.dial] || 9;

  const press = (k) => {
    if (stage === 'phone') {
      setDigits((d) => (k === 'del' ? d.slice(0, -1) : d.length < need ? d + k : d));
    } else {
      setCode((c) => (k === 'del' ? c.slice(0, -1) : c.length < 6 ? c + k : c));
    }
  };

  const send = async () => {
    if (digits.length < need) return Alert.alert('Phone number', `Please enter all ${need} digits.`);
    setBusy(true);
    try {
      await sendOtp(fullPhone);
      setCode('');
      setStage('code');
    } catch (err) {
      Alert.alert('Could not send code', err.response?.data?.error || 'Please check the number and try again.');
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (code.length < 6) return Alert.alert('Code', 'Enter the 6-digit code we texted you.');
    setBusy(true);
    try {
      const res = await verifyOtp(fullPhone, code);
      if (res.data?.verified) onVerified(fullPhone);
      else Alert.alert('Code', 'That code did not match. Try again.');
    } catch (err) {
      Alert.alert('Code', err.response?.data?.error || 'That code did not match. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const isPhone = stage === 'phone';

  return (
    <SafeAreaView style={styles.safe}>
      <ScreenHeader
        title={isPhone ? 'Mobile' : 'Code'}
        onBack={isPhone ? onBack : () => setStage('phone')}
        right={isPhone ? '1 / 4' : '2 / 4'}
      />
      <StepBars step={isPhone ? 1 : 2} />

      <View style={styles.body}>
        {isPhone ? (
          <>
            <TouchableOpacity style={styles.field} onPress={() => setPicker(true)} activeOpacity={0.8}>
              <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
                <Flag code={country.code} width={24} />
                <View style={{ marginLeft: 10 }}>
                  <Text style={styles.fieldValue}>{country.name} · {country.dial}</Text>
                  <Text style={styles.fieldHint}>Country</Text>
                </View>
              </View>
              <Icon name="chevronRight" size={18} color={COLORS.navy} />
            </TouchableOpacity>

            <View style={[styles.field, styles.fieldActive]}>
              <View>
                <Text style={styles.fieldCaps}>NUMBER</Text>
                <Text style={[styles.number, !digits && { color: COLORS.textLight }]}>
                  {digits ? formatLocal(digits, country.dial) : formatLocal('0'.repeat(need), country.dial).replace(/0/g, '0')}
                </Text>
              </View>
            </View>
          </>
        ) : (
          <>
            <Text style={styles.codeInfo}>We texted a 6-digit code to {country.dial} {formatLocal(digits, country.dial)}</Text>
            <View style={styles.codeRow}>
              {Array.from({ length: 6 }).map((_, i) => (
                <View key={i} style={[styles.codeBox, i === code.length && styles.fieldActive]}>
                  <Text style={styles.codeDigit}>{code[i] || ''}</Text>
                </View>
              ))}
            </View>
          </>
        )}

        <TouchableOpacity style={styles.primary} onPress={isPhone ? send : verify} disabled={busy} activeOpacity={0.85}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{isPhone ? 'Send code' : 'Verify'}</Text>}
        </TouchableOpacity>
        {!isPhone && (
          <TouchableOpacity onPress={send} disabled={busy} style={{ alignSelf: 'center', marginBottom: 6 }}>
            <Text style={styles.resend}>Resend code</Text>
          </TouchableOpacity>
        )}

        <Keypad onKey={press} />
      </View>

      <Modal visible={picker} transparent animationType="slide" onRequestClose={() => setPicker(false)}>
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={() => setPicker(false)}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Country</Text>
            {COUNTRIES.map((c) => (
              <TouchableOpacity key={c.code} style={styles.sheetRow} onPress={() => { setCountry(c); setDigits(''); setPicker(false); }}>
                <Flag code={c.code} width={26} />
                <Text style={styles.sheetName}>{c.name}</Text>
                <Text style={styles.sheetDial}>{c.dial}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.cream },
  body: { paddingHorizontal: 20 },
  field: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: COLORS.white, borderRadius: 18, borderWidth: 1, borderColor: COLORS.border,
    paddingHorizontal: 18, paddingVertical: 14, marginBottom: 12,
  },
  fieldActive: { borderColor: COLORS.gold, borderWidth: 1.5 },
  fieldValue: { fontSize: 17, fontWeight: '700', color: COLORS.navy },
  fieldHint: { fontSize: 12, color: COLORS.textMid, marginTop: 2 },
  fieldCaps: { fontSize: 11, color: COLORS.textMid, letterSpacing: 0.5 },
  number: { fontSize: 22, fontWeight: '700', color: COLORS.navy, marginTop: 2, letterSpacing: 0.5 },

  codeInfo: { fontSize: 14, color: COLORS.textMid, marginBottom: 14, textAlign: 'center' },
  codeRow: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  codeBox: {
    flex: 1, height: 58, borderRadius: 14, backgroundColor: COLORS.white,
    borderWidth: 1, borderColor: COLORS.border, alignItems: 'center', justifyContent: 'center',
  },
  codeDigit: { fontSize: 24, fontWeight: '800', color: COLORS.navy },
  resend: { color: COLORS.gold, fontWeight: '700', fontSize: 14, paddingVertical: 4 },

  primary: { height: 58, borderRadius: 18, backgroundColor: '#03103F', alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  primaryText: { color: '#fff', fontSize: 18, fontWeight: '700' },

  keypad: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 10 },
  key: {
    width: '31.5%', height: 56, borderRadius: 16, backgroundColor: COLORS.white,
    borderWidth: 1, borderColor: '#EFE3CC', alignItems: 'center', justifyContent: 'center',
  },
  keyBlank: { backgroundColor: 'transparent', borderWidth: 0 },
  keyText: { fontSize: 24, fontWeight: '800', color: COLORS.navy },

  backdrop: { flex: 1, backgroundColor: 'rgba(1,18,64,0.35)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: COLORS.cream, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: 36 },
  sheetTitle: { fontSize: 18, fontWeight: '800', color: COLORS.navy, marginBottom: 8 },
  sheetRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#EFE6D6' },
  sheetName: { flex: 1, marginLeft: 12, fontSize: 16, fontWeight: '600', color: COLORS.navy },
  sheetDial: { fontSize: 15, color: COLORS.textMid },
});
