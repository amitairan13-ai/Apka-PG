// Words for room types, shared by the bed map and the rooms screens.
const SHARING = { 1: 'Single', 2: 'Double', 3: 'Triple' };

export const sharingName = (n) => SHARING[n] || `${n}-sharing`;
export const sharingOption = (n) =>
  SHARING[n] ? `${SHARING[n]} (${n} bed${n > 1 ? 's' : ''})` : `${n} beds`;

export const ELEC = {
  meter: ['Sub-meter', 'Room’s units split by days stayed'],
  fixed: ['Fixed per bed', 'Same amount every month'],
  none: ['Included in rent', 'No separate electricity bill'],
};

/** "Triple · AC · Attached bath · Balcony" */
export const roomType = (r) =>
  [
    sharingName(r.sharing),
    r.ac ? 'AC' : 'Non-AC',
    r.attached_bath ? 'Attached bath' : 'Common bath',
    r.balcony && 'Balcony',
  ]
    .filter(Boolean)
    .join(' · ');

export const roomsPath = (propertyId) => `/properties/${propertyId}/rooms`;
