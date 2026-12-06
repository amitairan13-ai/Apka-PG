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

/** Things inside a room (the same keys as the server's list, in the same order). */
export const AMENITIES = {
  geyser: 'Geyser',
  wardrobe: 'Wardrobe',
  study_table: 'Study table',
  tv: 'TV',
  fridge: 'Fridge',
  cooler: 'Cooler',
  window: 'Window',
  kitchenette: 'Kitchenette',
};

/** Things the whole PG gives everyone. */
export const FACILITIES = {
  wifi: 'Wi-Fi',
  laundry: 'Laundry service',
  washing_machine: 'Washing machine',
  meals: 'Meals',
  housekeeping: 'Room cleaning',
  power_backup: 'Power backup',
  ro_water: 'RO drinking water',
  hot_water: 'Hot water',
  cctv: 'CCTV',
  security: 'Security guard',
  bike_parking: 'Two-wheeler parking',
  car_parking: 'Car parking',
  lift: 'Lift',
  gym: 'Gym',
  common_tv: 'Common TV',
  common_fridge: 'Common fridge',
  study_area: 'Study area',
  iron: 'Iron',
};

/** "Geyser, TV" — labels for a list of keys, in list order. */
export const amenityText = (keys, names = AMENITIES) =>
  (keys || [])
    .map((k) => names[k])
    .filter(Boolean)
    .join(', ');
