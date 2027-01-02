// Use the same numbering for registration lookup and the outgoing sim_slot.
export function slot(sim) {
  const n = /^(?:(?:sim|slot|卡槽|卡)[ _-]?)?(\d{1,6})$/i.exec(sim)
  return n ? Number(n[1]) : sim
}

// Index only unique numbered registrations. For a collision, returning the
// original label preserves exact matches and leaves all other spellings unbound.
export function slotResolver(registrations) {
  const devices = new Map()
  for (const { deviceId, sim } of registrations) {
    const number = slot(sim)
    if (typeof number !== 'number') continue
    if (!devices.has(deviceId)) devices.set(deviceId, new Map())
    const slots = devices.get(deviceId)
    slots.set(number, slots.has(number) ? null : sim)
  }
  return (deviceId, sim) => devices.get(deviceId)?.get(slot(sim)) ?? sim
}
