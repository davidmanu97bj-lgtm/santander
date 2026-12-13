'use strict';

// Reserved for real Firebase Auth logins provisioned by the project owner.
// A display name, client flag or editable driver profile cannot opt out of ARCA.
function isTrialDriver(uid) {
  return typeof uid === 'string' && /^explora_trial_[a-f0-9]{32}$/.test(uid);
}

module.exports = {isTrialDriver};
