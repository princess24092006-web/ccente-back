function evaluatePasswordStrength(rawPassword) {
  const password = (rawPassword ?? '').toString();
  const checks = {
    minLength: password.length >= 8,
    hasUpper: /[A-Z]/.test(password),
    hasLower: /[a-z]/.test(password),
    hasNumber: /[0-9]/.test(password),
    hasSpecial: /[^A-Za-z0-9\s]/.test(password),
  };

  const passedCount = Object.values(checks).filter(Boolean).length;
  const meetsStandards = passedCount === 5;

  let level = 'BAJA';
  let label = 'Baja';
  if (meetsStandards) {
    level = 'ALTA';
    label = 'Alta';
  } else if (checks.minLength && passedCount >= 3) {
    level = 'MEDIA';
    label = 'Media';
  } else if (passedCount >= 3) {
    level = 'MEDIA';
    label = 'Media';
  }

  return {
    level,
    label,
    score: passedCount,
    total: 5,
    meetsStandards,
    checks,
  };
}

function assertPasswordMeetsStandards(rawPassword) {
  const result = evaluatePasswordStrength(rawPassword);
  if (!result.meetsStandards) {
    const missing = [];
    if (!result.checks.minLength) missing.push('mínimo 8 caracteres');
    if (!result.checks.hasUpper) missing.push('una mayúscula (A-Z)');
    if (!result.checks.hasLower) missing.push('una minúscula (a-z)');
    if (!result.checks.hasNumber) missing.push('un número (0-9)');
    if (!result.checks.hasSpecial) missing.push('un carácter especial (ej. !@#$%)');

    const err = new Error(
      `La contraseña es de seguridad ${result.label}. Debe cumplir todos los estándares: ${missing.join(', ')}.`
    );
    err.status = 400;
    err.strength = result;
    throw err;
  }
  return result;
}

module.exports = {
  evaluatePasswordStrength,
  assertPasswordMeetsStandards,
};
