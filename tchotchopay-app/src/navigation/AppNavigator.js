import React from 'react';
import { ActivityIndicator, View, Text } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';

import { useAuth } from '../context/AuthContext';
import { useLang } from '../context/LangContext';

// Screens
import OnboardingScreen  from '../screens/OnboardingScreen';
import LoginScreen       from '../screens/LoginScreen';
import SignUpScreen      from '../screens/SignUpScreen';
import HomeScreen        from '../screens/HomeScreen';
import SendMoneyScreen   from '../screens/SendMoneyScreen';
import MarketplaceScreen from '../screens/MarketplaceScreen';
import WalletScreen      from '../screens/WalletScreen';
import TopUpScreen       from '../screens/TopUpScreen';
import QRPayScreen       from '../screens/QRPayScreen';
import ProfileScreen     from '../screens/ProfileScreen';
import SplashScreen      from '../screens/SplashScreen';
import CardScreen        from '../screens/CardScreen';
import VaultScreen       from '../screens/VaultScreen';
import { Icon as LineIcon } from '../components/DesignKit';

// Agent screens
import AgentHomeScreen  from '../screens/AgentHomeScreen';
import AgentLoadScreen  from '../screens/AgentLoadScreen';
import AgentFloatScreen from '../screens/AgentFloatScreen';

// Designer tab bar: outline icons, gold when active, gold underline under the label
const Icon = ({ name, focused }) => (
  <LineIcon name={name} size={26} strokeWidth={1.7} color={focused ? '#C4A035' : '#7A8299'} />
);
const TabLabel = ({ text, focused }) => (
  <View style={{ alignItems: 'center' }}>
    <Text style={{ fontSize: 12, fontWeight: '700', color: focused ? '#011240' : '#7A8299' }}>{text}</Text>
    <View style={{ width: 22, height: 3, borderRadius: 2, marginTop: 3, backgroundColor: focused ? '#C4A035' : 'transparent' }} />
  </View>
);

const Stack = createNativeStackNavigator();
const Tab   = createBottomTabNavigator();

const BRAND = { primary: '#011240', inactive: '#9aabc8', bg: '#FFF7ED', green: '#10B981', gold: '#C4A035' };

// ── Regular user tabs (Home | Send | Market | Profile) ──────────────────
function MainTabs({ isAgent }) {
  const { t } = useLang();
  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: BRAND.gold,
        tabBarInactiveTintColor: BRAND.inactive,
        tabBarStyle: {
          backgroundColor: BRAND.bg,
          borderTopWidth: 0,
          elevation: 0,
          height: 96,
          paddingHorizontal: 22,
          paddingTop: 10,
          paddingBottom: 26,
        },
        tabBarBackground: () => (
          <View style={{ flex: 1, backgroundColor: BRAND.bg }}>
            <View style={{ position: 'absolute', left: 14, right: 14, top: 2, bottom: 18, backgroundColor: '#FFFFFF', borderRadius: 26, borderWidth: 1, borderColor: '#E6D9C4' }} />
          </View>
        ),
        tabBarItemStyle: { borderRadius: 18, marginVertical: 2 },
        tabBarActiveBackgroundColor: '#FBF1E1',
      }}
    >
      <Tab.Screen
        name="Home"
        component={HomeScreen}
        options={{
          tabBarLabel: ({ focused }) => <TabLabel text={t.home || 'Home'} focused={focused} />,
          tabBarIcon: ({ focused }) => <Icon name="home" focused={focused} />,
        }}
      />
      <Tab.Screen
        name="Send"
        component={SendMoneyScreen}
        options={{
          tabBarLabel: ({ focused }) => <TabLabel text={t.send || 'Send'} focused={focused} />,
          tabBarIcon: ({ focused }) => <Icon name="arrowRight" focused={focused} />,
        }}
      />
      <Tab.Screen
        name="Marketplace"
        component={MarketplaceScreen}
        options={{
          tabBarLabel: ({ focused }) => <TabLabel text={t.market || 'Market'} focused={focused} />,
          tabBarIcon: ({ focused }) => <Icon name="basket" focused={focused} />,
        }}
      />

      {/* Agent tab — only appears when user is an approved agent */}
      {isAgent && (
        <Tab.Screen
          name="AgentHome"
          component={AgentHomeScreen}
          options={{
            tabBarLabel: ({ focused }) => <TabLabel text="Agent" focused={focused} />,
            tabBarIcon: ({ focused }) => <Icon name="cards" focused={focused} />,
            tabBarActiveTintColor: BRAND.green,
          }}
        />
      )}

      <Tab.Screen
        name="Profile"
        component={ProfileScreen}
        options={{
          tabBarLabel: ({ focused }) => <TabLabel text={t.profile || 'Profile'} focused={focused} />,
          tabBarIcon: ({ focused }) => <Icon name="user" focused={focused} />,
        }}
      />
    </Tab.Navigator>
  );
}

// ── Main stack — tabs + screens reachable via navigation.navigate() ──────
function MainStack() {
  const { user } = useAuth();

  // Agent flag: true when user has is_agent=true OR agent_status='active' in their profile
  // The login function should return this from Supabase agent_floats check
  const isAgent = !!(user?.is_agent || user?.agent_status === 'active');

  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      {/* Main tabs */}
      <Stack.Screen name="Tabs">
        {() => <MainTabs isAgent={isAgent} />}
      </Stack.Screen>

      {/* Standard screens */}
      <Stack.Screen name="Wallet"  component={WalletScreen} />
      <Stack.Screen name="TopUp"   component={TopUpScreen} />
      <Stack.Screen name="QRPay"   component={QRPayScreen} />
      <Stack.Screen name="Card"    component={CardScreen} />
      <Stack.Screen name="Vault"   component={VaultScreen} />

      {/* Agent screens — always registered so navigation.navigate() works */}
      <Stack.Screen name="AgentLoad"  component={AgentLoadScreen} />
      <Stack.Screen name="AgentFloat" component={AgentFloatScreen} />
    </Stack.Navigator>
  );
}

// ── Root navigator ───────────────────────────────────────────────────────
export default function AppNavigator() {
  const { user, loading } = useAuth();

  if (loading) {
    return <SplashScreen />;
  }

  return (
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {user ? (
          <Stack.Screen name="Main" component={MainStack} />
        ) : (
          <>
            <Stack.Screen name="Splash"     component={SplashScreen} />
            <Stack.Screen name="Onboarding" component={OnboardingScreen} />
            <Stack.Screen name="Login"      component={LoginScreen} />
            <Stack.Screen name="SignUp"     component={SignUpScreen} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
