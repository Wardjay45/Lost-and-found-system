import React from 'react';
import { View, Text, Image, StyleSheet, SafeAreaView } from 'react-native';
import { TouchableOpacity } from './SpeechControls';
import KeyboardAwareForm from './KeyboardAwareForm';
import FormIcon from './FormIcon';
import { useAccessibility } from '../context/AccessibilityContext';

export default function AuthFormLayout({ title, subtitle, step, busy, onBack, formRef, children }) {
  const { themeColors: colors, scaledFontSize, accessibilityStyles: HC } = useAccessibility();
  return <SafeAreaView style={[styles.page, { backgroundColor: colors.background }]}>
    <KeyboardAwareForm ref={formRef} contentContainerStyle={styles.scroll}>
      <View style={styles.content}>
        <TouchableOpacity disabled={busy} onPress={onBack} accessibilityLabel="Back to sign in" style={[styles.back, HC.touch]}>
          <FormIcon name="arrow-left" color={colors.accent} size={20} />
          <Text style={{ color: colors.accent, fontSize: scaledFontSize(14), fontWeight: '600' }}>Back to sign in</Text>
        </TouchableOpacity>
        <Image source={require('../../assets/logo.png')} style={styles.logo} accessibilityLabel="Lost and Found" />
        <Text style={[styles.step, { color: colors.accent, fontSize: scaledFontSize(12) }]}>{step}</Text>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text, fontSize: scaledFontSize(28) }]}>{title}</Text>
        <Text style={[styles.subtitle, { color: colors.muted, fontSize: scaledFontSize(15), lineHeight: scaledFontSize(24) }]}>{subtitle}</Text>
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>{children}</View>
        <Text style={[styles.footer, { color: colors.muted, fontSize: scaledFontSize(12) }]}>Lost &amp; Found · Report. Track. Recover.</Text>
      </View>
    </KeyboardAwareForm>
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  page: { flex: 1 }, scroll: { flexGrow: 1, padding: 24, paddingBottom: 40 },
  content: { width: '100%', maxWidth: 480, alignSelf: 'center' }, back: { flexDirection: 'row', gap: 10, alignItems: 'center', marginBottom: 28, alignSelf: 'flex-start' },
  logo: { width: 64, height: 64, borderRadius: 16, marginBottom: 24 }, step: { fontWeight: '800', letterSpacing: 1, marginBottom: 10 },
  title: { fontWeight: '800', marginBottom: 12 }, subtitle: { lineHeight: 24, marginBottom: 28 },
  card: { borderWidth: 1, borderRadius: 24, padding: 20, gap: 16 }, footer: { textAlign: 'center', marginTop: 28 },
});
