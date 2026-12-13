import {
  View,
  Text,
  Pressable,
  TextInput,
  ActivityIndicator,
} from "react-native";
export const Box = ({ ui = "", children, ...props }) => (
  <View dataSet={{ ui }} {...props}>
    {children}
  </View>
);
export const T = ({ ui = "", children, ...props }) => (
  <Text dataSet={{ ui }} {...props}>
    {children}
  </Text>
);
export const Heading = ({ children, level = 1, ...props }) => (
  <T
    accessibilityRole="header"
    aria-level={level}
    ui={level === 1 ? "title" : "heading"}
    {...props}
  >
    {children}
  </T>
);
export function Button({
  children,
  onPress,
  variant = "primary",
  disabled,
  busy,
  ...props
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled || busy}
      accessibilityState={{
        disabled: Boolean(disabled || busy),
        busy: Boolean(busy),
      }}
      dataSet={{ ui: `button ${variant}` }}
      onPress={onPress}
      {...props}
    >
      <T ui="button-label">{busy ? "正在处理…" : children}</T>
    </Pressable>
  );
}
export function Field({
  label,
  value,
  onChange,
  multiline,
  secret,
  hint,
  hideLabel = false,
  ...props
}) {
  return (
    <Box ui="field">
      {!hideLabel && <T ui="field-label">{label}</T>}
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        secureTextEntry={secret}
        dataSet={{ ui: `input ${multiline ? "textarea" : ""}` }}
        {...props}
      />
      {hint && <T ui="muted small">{hint}</T>}
    </Box>
  );
}
export const Pill = ({ children, tone = "" }) => (
  <T ui={`pill ${tone}`}>{children}</T>
);
export const ErrorBox = ({ message, retry }) =>
  message ? (
    <Box ui="error" accessibilityRole="alert">
      <T>{message}</T>
      {retry && (
        <Button variant="quiet" onPress={retry}>
          重试
        </Button>
      )}
    </Box>
  ) : null;
export const Loading = () => (
  <Box ui="loading" accessibilityRole="status">
    <ActivityIndicator color="var(--accent)" />
    <T ui="muted">正在读取学习资料…</T>
  </Box>
);
export function Resource({ resource, children }) {
  if (resource.loading) return <Loading />;
  if (!resource.data)
    return <ErrorBox message={resource.error} retry={resource.reload} />;
  return (
    <>
      <ErrorBox message={resource.error} retry={resource.reload} />
      {children(resource.data)}
    </>
  );
}
export const dateText = (value) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "";
export function PageHead({ title, subtitle, children }) {
  return (
    <Box ui="page-head">
      <Box ui="head-copy">
        <Heading>{title}</Heading>
        {subtitle && <T ui="muted">{subtitle}</T>}
      </Box>
      {children && <Box ui="actions">{children}</Box>}
    </Box>
  );
}
