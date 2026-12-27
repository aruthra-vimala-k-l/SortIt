// Same code builds two apps. EXPO_PUBLIC_VARIANT=pharmacy makes the pharmacy app
// with its own Android package so both can be installed side by side.
module.exports = ({ config }) => {
  const pharmacy = process.env.EXPO_PUBLIC_VARIANT === 'pharmacy';
  if (!pharmacy) return config;
  return {
    ...config,
    name: 'Sortit Pharmacy',
    scheme: 'sortit-pharmacy',
    android: { ...config.android, package: 'in.sortit.pharmacy' },
  };
};
