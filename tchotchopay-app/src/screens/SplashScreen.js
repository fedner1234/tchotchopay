import React, { useEffect, useRef } from 'react';
import { View, Text, Image, StyleSheet, Animated } from 'react-native';
import { Flag } from '../components/DesignKit';

// Designer screen 01 — navy splash: logo tile, name, tagline, corridor flags,
// gold loading bar, "USD · BASE · CIRCLE".
// Shown while the app restores the session; if `navigation` is passed it moves on to Onboarding.
export default function SplashScreen({ navigation }) {
  const fade = useRef(new Animated.Value(0)).current;
  const bar  = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(fade, { toValue: 1, duration: 500, useNativeDriver: true }).start();
    Animated.timing(bar,  { toValue: 1, duration: 2000, useNativeDriver: false }).start();
    if (!navigation) return undefined;
    const timer = setTimeout(() => navigation.replace('Onboarding'), 2200);
    return () => clearTimeout(timer);
  }, []);

  const barWidth = bar.interpolate({ inputRange: [0, 1], outputRange: ['8%', '100%'] });

  return (
    <View style={styles.container}>
      <Animated.View style={[styles.inner, { opacity: fade }]}>
        <View style={styles.logoTile}>
          <Image source={require('../../assets/t-mark.png')} style={styles.logo} resizeMode="contain" />
        </View>
        <Text style={styles.name}>TchotchoPay</Text>
        <Text style={styles.tagline}>Money for the Caribbean</Text>

        <View style={styles.flags}>
          {['ht', 'ca', 'fr', 'us', 'do'].map((c) => <Flag key={c} code={c} width={26} />)}
        </View>

        <View style={styles.track}>
          <Animated.View style={[styles.fill, { width: barWidth }]} />
        </View>
        <Text style={styles.rails}>USD · BASE · CIRCLE</Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#03103F', justifyContent: 'center', alignItems: 'center' },
  inner: { alignItems: 'center' },
  logoTile: {
    width: 92, height: 92, borderRadius: 24, borderWidth: 2, borderColor: '#D9B44A',
    backgroundColor: '#03103F', alignItems: 'center', justifyContent: 'center', marginBottom: 26,
  },
  logo: { width: 60, height: 60 },
  name: { color: '#FFFFFF', fontSize: 34, fontWeight: '800', letterSpacing: -0.8 },
  tagline: { color: 'rgba(255,255,255,0.85)', fontSize: 17, marginTop: 6 },
  flags: { flexDirection: 'row', gap: 10, marginTop: 22 },
  track: { width: 150, height: 4, borderRadius: 2, backgroundColor: '#1E2C5C', marginTop: 24, overflow: 'hidden' },
  fill: { height: 4, borderRadius: 2, backgroundColor: '#F2C230' },
  rails: { color: 'rgba(255,255,255,0.9)', fontSize: 14, fontWeight: '700', letterSpacing: 1, marginTop: 18 },
});
