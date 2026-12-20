import React, { useRef, useState } from 'react';
import { View, Text, ActivityIndicator } from 'react-native';
import { TextInput, TouchableOpacity } from './SpeechControls';
import FormIcon from './FormIcon';
import { useAccessibility } from '../context/AccessibilityContext';

export function AuthField({ label, formRef, password = false, code = false, ...props }) {
  const { themeColors: colors, scaledFontSize, accessibilityStyles: HC } = useAccessibility();
  const input = useRef(null), [visible, setVisible] = useState(false);
  return <View style={{ gap: 8 }}>
    <Text style={{ color: colors.text, fontSize: scaledFontSize(13), fontWeight: '700' }}>{label}</Text>
    <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.input, borderRadius: 14, paddingHorizontal: 12 }}>
      <TextInput {...props} ref={input} accessibilityLabel={label} secureTextEntry={password && !visible}
        onFocus={() => formRef?.current?.focusInput(input.current)} placeholderTextColor={colors.muted}
        style={[{ flex: 1, minWidth: 0, color: colors.text, paddingVertical: 14, fontSize: scaledFontSize(code ? 28 : 16) }, code && { textAlign: 'center', letterSpacing: 5, fontWeight: '700' }]} />
      {password && <TouchableOpacity disabled={props.editable === false} onPress={() => setVisible(value => !value)} accessibilityLabel={visible ? 'Hide password' : 'Show password'} style={[{ padding: 10 }, HC.touch]}><FormIcon name={visible ? 'eye-off' : 'eye'} color={colors.muted} size={20} /></TouchableOpacity>}
    </View>
  </View>;
}
export function AuthButton({ label, busy = false, disabled = false, secondary = false, onPress }) {
  const { themeColors: colors, activeTheme, scaledFontSize, accessibilityStyles: HC } = useAccessibility();
  const unavailable = busy || disabled;
  const foreground = secondary ? colors.accent : activeTheme === 'contrast' ? '#000000' : '#ffffff';
  return <TouchableOpacity onPress={onPress} disabled={unavailable} accessibilityLabel={label} accessibilityState={{ busy, disabled: unavailable }}
    style={[{ minHeight: 52, paddingVertical: 14, paddingHorizontal: 12, borderRadius: 14, flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center', alignItems: 'center', backgroundColor: secondary ? colors.input : activeTheme === 'contrast' ? colors.accent : '#4338ca', opacity: unavailable ? 0.6 : 1 }, HC.touch]}>
    {busy && <ActivityIndicator color={foreground} />}
    <Text style={{ color: foreground, fontSize: scaledFontSize(15), textAlign: 'center', fontWeight: '700', flexShrink: 1 }}>{label}</Text>
  </TouchableOpacity>;
}
export function AuthNotice({ message, error = false }) {
  const { themeColors: colors, activeTheme, scaledFontSize } = useAccessibility();
  if (!message) return null;
  return <Text accessibilityRole={error ? 'alert' : 'text'} accessibilityLiveRegion="polite" style={{ color: error ? activeTheme === 'dark' ? '#fca5a5' : colors.danger : colors.muted, fontSize: scaledFontSize(14), lineHeight: scaledFontSize(21) }}>{message}</Text>;
}
