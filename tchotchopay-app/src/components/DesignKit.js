// TchotchoPay design kit — icons, flags and shared pieces from the designer's mobile screens.
// Every small sign in the designs lives here so all screens draw them the same way.
import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Image } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path, Rect, Circle, Line, Polygon, G } from 'react-native-svg';
import { COLORS } from '../theme/colors';

// ── Line icons (24×24, stroke) ─────────────────────────────────────────────
const ICON_PATHS = {
  home: (c) => <Path d="M3.5 10.5L12 4l8.5 6.5V20a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z" stroke={c} />,
  arrowRight: (c) => <Path d="M4 12h15M13 6l6 6-6 6" stroke={c} />,
  basket: (c) => <Path d="M3.5 7.5h17l-2.2 11.5a1 1 0 0 1-1 .8H6.7a1 1 0 0 1-1-.8z" stroke={c} />,
  user: (c) => (
    <G stroke={c}>
      <Circle cx="12" cy="8" r="4" />
      <Path d="M4 21c1.4-4 4.4-6 8-6s6.6 2 8 6" />
    </G>
  ),
  plane: (c) => <Path d="M21.5 2.5L10.8 13.2M21.5 2.5l-6.8 19-3.9-8.3-8.3-3.9z" stroke={c} />,
  cart: (c) => (
    <G stroke={c}>
      <Path d="M2.5 4h2.6l2.3 10.6h10.8L20.8 7.5H6.4" />
      <Circle cx="9.5" cy="19" r="1.4" />
      <Circle cx="17" cy="19" r="1.4" />
      <Path d="M10 10.5h7" />
    </G>
  ),
  cards: (c) => (
    <G stroke={c}>
      <Rect x="3" y="7" width="16" height="11" rx="2" />
      <Path d="M3 10.5h16M6 15h4" />
      <Path d="M7 4.5h12a2 2 0 0 1 2 2v8" />
    </G>
  ),
  qr: (c) => (
    <G stroke={c}>
      <Rect x="4" y="4" width="6" height="6" rx="1" />
      <Rect x="14" y="4" width="6" height="6" rx="1" />
      <Rect x="4" y="14" width="6" height="6" rx="1" />
      <Path d="M14 14h2.5v2.5H14zM18 18h2v2h-2zM18 14h2M14 19.5h2" />
    </G>
  ),
  chevronLeft: (c) => <Path d="M15 5l-7 7 7 7" stroke={c} />,
  chevronRight: (c) => <Path d="M9 5l7 7-7 7" stroke={c} />,
  backspace: (c) => (
    <G stroke={c}>
      <Path d="M21 5H8.5L2.5 12l6 7H21a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z" />
      <Path d="M11.5 9l6 6M17.5 9l-6 6" />
    </G>
  ),
};

export function Icon({ name, size = 22, color = COLORS.navy, strokeWidth = 1.8 }) {
  const draw = ICON_PATHS[name];
  if (!draw) return null;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {draw(color)}
    </Svg>
  );
}

// ── Flags (3:2) ────────────────────────────────────────────────────────────
const FLAG_DRAW = {
  ht: () => (
    <G>
      <Rect width="30" height="10" fill="#00209F" />
      <Rect y="10" width="30" height="10" fill="#D21034" />
      <Rect x="11" y="6.5" width="8" height="7" fill="#FFFFFF" />
      <Rect x="13.5" y="9" width="3" height="3" fill="#016A16" />
    </G>
  ),
  us: () => (
    <G>
      <Rect width="30" height="20" fill="#FFFFFF" />
      {[0, 2, 4, 6, 8, 10, 12].map((i) => (
        <Rect key={i} y={i * (20 / 13)} width="30" height={20 / 13} fill="#B22234" />
      ))}
      <Rect width="13" height={20 * 7 / 13} fill="#3C3B6E" />
    </G>
  ),
  fr: () => (
    <G>
      <Rect width="10" height="20" fill="#0055A4" />
      <Rect x="10" width="10" height="20" fill="#FFFFFF" />
      <Rect x="20" width="10" height="20" fill="#EF4135" />
    </G>
  ),
  es: () => (
    <G>
      <Rect width="30" height="20" fill="#AA151B" />
      <Rect y="5" width="30" height="10" fill="#F1BF00" />
    </G>
  ),
  ca: () => (
    <G>
      <Rect width="30" height="20" fill="#FFFFFF" />
      <Rect width="7.5" height="20" fill="#D80621" />
      <Rect x="22.5" width="7.5" height="20" fill="#D80621" />
      <Path d="M15 4.5l1.2 2.4 1.6-.6-.5 3.3 1.9-1.6.6 1.3 1.6-.3-.8 2 1 .6-3.4 2.4.3 1.2-2.8-.4V17h-1.4v-2.2l-2.8.4.3-1.2-3.4-2.4 1-.6-.8-2 1.6.3.6-1.3 1.9 1.6-.5-3.3 1.6.6z" fill="#D80621" />
    </G>
  ),
  do: () => (
    <G>
      <Rect width="30" height="20" fill="#FFFFFF" />
      <Rect width="13" height="8" fill="#002D62" />
      <Rect x="17" width="13" height="8" fill="#CE1126" />
      <Rect y="12" width="13" height="8" fill="#CE1126" />
      <Rect x="17" y="12" width="13" height="8" fill="#002D62" />
    </G>
  ),
};

export function Flag({ code, width = 24 }) {
  const draw = FLAG_DRAW[code];
  if (!draw) return null;
  const height = Math.round(width * 2 / 3);
  return (
    <View style={{ width, height, borderRadius: 3, overflow: 'hidden', borderWidth: 0.5, borderColor: 'rgba(0,0,0,0.12)' }}>
      <Svg width={width} height={height} viewBox="0 0 30 20">{draw()}</Svg>
    </View>
  );
}

// ── Blue balance card (Home, Wallet, Vault) ────────────────────────────────
export function BalanceCard({ children, style, minHeight }) {
  return (
    <View style={[kit.cardOuter, style]}>
      <LinearGradient
        colors={['#2C4DB5', '#1B3794', '#0A1A57']}
        start={{ x: 0, y: 0 }} end={{ x: 0.9, y: 1 }}
        style={[kit.cardInner, minHeight ? { minHeight } : null]}
      >
        {/* gold accent along the top edge */}
        <View style={kit.goldTop} />
        <View style={kit.navyTop} />
        {/* glass stripes */}
        <View style={[kit.stripe, { left: '22%' }]} />
        <View style={[kit.stripe, { left: '32%', width: 22 }]} />
        {/* crystal facets, top right */}
        <Svg style={kit.facets} width={120} height={120} viewBox="0 0 120 120">
          <Polygon points="10,0 120,0 120,45 75,95" fill="#4FA3F0" opacity="0.85" />
          <Polygon points="75,0 120,0 120,40" fill="#1F6FD8" opacity="0.9" />
          <Polygon points="120,48 120,95 82,100" fill="#2E86E8" opacity="0.75" />
          <Line x1="75" y1="95" x2="120" y2="20" stroke="#0B2A7A" strokeWidth="3" />
          <Line x1="62" y1="0" x2="120" y2="70" stroke="#0B2A7A" strokeWidth="3" />
        </Svg>
        <View style={{ zIndex: 2 }}>{children}</View>
      </LinearGradient>
    </View>
  );
}

// Gold-outlined button that sits on the blue card (Send · Add · Receive · Cash Out)
export function CardButton({ label, onPress }) {
  return (
    <TouchableOpacity style={kit.cardBtn} onPress={onPress} activeOpacity={0.75}>
      <Text style={kit.cardBtnText} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  );
}

// Screen title row: ‹  Title  right-text
export function ScreenHeader({ title, onBack, right }) {
  return (
    <View style={kit.header}>
      <TouchableOpacity onPress={onBack} disabled={!onBack} hitSlop={12} style={kit.headerSide}>
        {onBack ? <Icon name="chevronLeft" size={22} color={COLORS.navy} /> : null}
      </TouchableOpacity>
      <Text style={kit.headerTitle}>{title}</Text>
      <View style={[kit.headerSide, { alignItems: 'flex-end' }]}>
        {right ? <Text style={kit.headerRight}>{right}</Text> : null}
      </View>
    </View>
  );
}

// Step progress: 4 bars, gold up to the current step
export function StepBars({ step, total = 4 }) {
  return (
    <View style={kit.steps}>
      {Array.from({ length: total }).map((_, i) => (
        <View key={i} style={[kit.stepBar, i < step && kit.stepBarOn]} />
      ))}
    </View>
  );
}

// Small caps section label: QUICK ACTIONS · RECENT · VS HOLDING GOURDES
export function SectionLabel({ children, right, onRightPress }) {
  return (
    <View style={kit.sectionRow}>
      <Text style={kit.sectionLabel}>{children}</Text>
      {right ? (
        <TouchableOpacity onPress={onRightPress} hitSlop={8}>
          <Text style={kit.sectionRight}>{right}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

// White rounded list card with thin dividers between rows
export function ListCard({ rows, style }) {
  return (
    <View style={[kit.listCard, style]}>
      {rows.map((r, i) => (
        <View key={r.label} style={[kit.listRow, i < rows.length - 1 && kit.listDivider]}>
          <Text style={kit.listLabel}>{r.label}</Text>
          <Text style={[kit.listValue, r.color ? { color: r.color } : null]}>{r.value}</Text>
        </View>
      ))}
    </View>
  );
}

export const DISPLAY_FONT = { fontWeight: '800', letterSpacing: -0.6 };

// TchotchoPay brand mark: gold-framed T logo + name + tagline.
// onDark = white text (navy screens); otherwise navy text (cream screens).
export function BrandMark({ onDark = false, size = 64, showTagline = true }) {
  const text = onDark ? '#FFFFFF' : COLORS.navy;
  return (
    <View style={{ alignItems: 'center' }}>
      <View style={{
        width: size + 22, height: size + 22, borderRadius: (size + 22) * 0.26, borderWidth: 2, borderColor: '#D9B44A',
        backgroundColor: onDark ? '#03103F' : '#FFFFFF', alignItems: 'center', justifyContent: 'center', marginBottom: 12,
      }}>
        <Image source={require('../../assets/t-mark.png')} style={{ width: size, height: size }} resizeMode="contain" />
      </View>
      <Text style={{ fontSize: 28, color: text, ...DISPLAY_FONT }}>TchotchoPay</Text>
      {showTagline ? (
        <Text style={{ fontSize: 14, color: onDark ? 'rgba(255,255,255,0.8)' : COLORS.textMid, marginTop: 2 }}>Money for the Caribbean</Text>
      ) : null}
    </View>
  );
}

const kit = StyleSheet.create({
  cardOuter: {
    borderRadius: 24, borderWidth: 1.5, borderColor: COLORS.gold, overflow: 'hidden',
    shadowColor: '#0A1A57', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.25, shadowRadius: 18, elevation: 8,
  },
  cardInner: { padding: 20, paddingTop: 22, overflow: 'hidden' },
  goldTop: { position: 'absolute', top: 0, left: 0, width: '50%', height: 4, backgroundColor: COLORS.gold, zIndex: 3 },
  navyTop: { position: 'absolute', top: 0, left: '50%', right: 0, height: 4, backgroundColor: '#061347', zIndex: 3 },
  stripe: {
    position: 'absolute', top: -40, bottom: -40, width: 34,
    backgroundColor: 'rgba(255,255,255,0.13)', transform: [{ rotate: '22deg' }],
  },
  facets: { position: 'absolute', top: 0, right: 0 },
  cardBtn: {
    flex: 1, height: 40, borderRadius: 12, borderWidth: 1.5, borderColor: '#D9B44A',
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(1,18,64,0.25)',
  },
  cardBtnText: { color: '#E2C86A', fontSize: 13, fontWeight: '700' },

  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingTop: 8, paddingBottom: 14 },
  headerSide: { width: 56, justifyContent: 'center' },
  headerTitle: { flex: 1, textAlign: 'center', fontSize: 26, color: COLORS.navy, ...DISPLAY_FONT },
  headerRight: { fontSize: 12, color: COLORS.textMid, fontWeight: '500' },

  steps: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, marginBottom: 18 },
  stepBar: { flex: 1, height: 4, borderRadius: 2, backgroundColor: '#E9DFCB' },
  stepBarOn: { backgroundColor: COLORS.gold },

  sectionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginHorizontal: 20, marginBottom: 8, marginTop: 4 },
  sectionLabel: { fontSize: 13, fontWeight: '700', color: COLORS.textMid, letterSpacing: 0.4 },
  sectionRight: { fontSize: 13, color: COLORS.textMid },

  listCard: { backgroundColor: COLORS.white, borderRadius: 20, borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 18 },
  listRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 15 },
  listDivider: { borderBottomWidth: 1, borderBottomColor: '#EFE6D6' },
  listLabel: { fontSize: 16, fontWeight: '700', color: COLORS.navy },
  listValue: { fontSize: 16, fontWeight: '700', color: COLORS.navy },
});
