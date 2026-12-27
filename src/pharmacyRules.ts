// Pure pharmacy rules (no React), shared by the app and tested in node.
const kmBetween = (aLat: number, aLng: number, bLat: number, bLng: number) => {   // same formula as sim/personas kmBetween
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(bLat - aLat) / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLng - aLng) / 2) ** 2;
  return Math.round(12742 * Math.asin(Math.min(1, Math.sqrt(h))) * 10) / 10;
};

export type PharmacyForm = {
  name: string; ownerName: string; phone: string; address: string; city: string; pincode: string; lat?: number; lng?: number;
  licenceNo: string; licenceState: string; licenceValidUntil: string; pharmacistName: string; pharmacistRegNo: string;
};


/** A real calendar date in YYYY-MM-DD (JS silently turns 2031-02-31 into 3 March; the database would reject it). */
export function validDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[1] <= 2100;
}

/** Straight-line distance text for a request as a pharmacy sees it (customer location is rounded to ~1 km). Never a made-up number. */
export function distanceLabel(req: { lat?: number; lng?: number } | undefined, ph: { lat?: number; lng?: number } | undefined): string {
  if (!req || req.lat == null || req.lng == null || !ph || ph.lat == null || ph.lng == null) return 'Within 5 km';
  const d = kmBetween(req.lat, req.lng, ph.lat, ph.lng);
  return d < 1 ? 'Under 1 km' : `About ${d.toFixed(1)} km`;
}

// Same checks the database enforces, so people see the problem before they submit.
export function validateForm(f: PharmacyForm, hasDoc: boolean): string | null {
  if (f.name.trim().length < 2) return 'Enter the pharmacy name.';
  if (f.ownerName.trim().length < 2) return 'Enter the owner name.';
  if (!/^[6-9]\d{9}$/.test(f.phone.replace(/\D/g, '').slice(-10))) return 'Enter a 10-digit mobile number for the pharmacy.';
  if (f.address.trim().length < 5) return 'Enter the full shop address.';
  if (!f.city.trim()) return 'Enter the city.';
  if (!/^[1-9]\d{5}$/.test(f.pincode.trim())) return 'Enter a 6-digit PIN code.';
  if (f.lat != null && f.lng != null && (Math.abs(f.lat) > 90 || Math.abs(f.lng) > 180 || (f.lat === 0 && f.lng === 0))) return 'The shop location is not a real place. Check the latitude and longitude.';
  if (f.lat == null || f.lng == null || Number.isNaN(f.lat) || Number.isNaN(f.lng)) return 'Add the shop location (use the location button) so nearby customers can be matched.';
  if (f.licenceNo.trim().length < 5) return 'Enter the drug licence number (Form 20 / 21).';
  if (!f.licenceState.trim()) return 'Enter the state that issued the licence.';
  if (!validDate(f.licenceValidUntil) || new Date(f.licenceValidUntil) < new Date(new Date().toDateString())) return 'Enter a licence expiry date in the future (YYYY-MM-DD).';
  if (!f.pharmacistName.trim() || !f.pharmacistRegNo.trim()) return 'Enter the registered pharmacist on duty and their registration number.';
  if (!hasDoc) return 'Upload a clear photo of the drug licence.';
  return null;
}
