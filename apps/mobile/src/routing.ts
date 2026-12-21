export function entryRoute(step: string) {
  if (step === 'loading') return null;
  if (step === 'challenge' || step === 'enroll') return '/mfa' as const;
  if (step === 'select') return '/select-workspace' as const;
  if (step === 'ready') return '/(workspace)/home' as const;
  return '/sign-in' as const;
}
