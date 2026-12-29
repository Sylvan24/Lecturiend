import { describe, expect, it } from 'vitest'
import { cardsOf, deviceOn, translatorDevice, type ListedDevice } from '../src/shared/cards'

const GB = 1024 ** 3
const device = (o: Partial<ListedDevice>): ListedDevice => ({ type: 'gpu', kind: 'vulkan', name: 'Vulkan0', description: 'RTX', pci: '0000:01:00.0', uuid: 'a', memoryTotal: 12 * GB, memoryFree: 10 * GB, ...o })
const cpu = device({ type: 'cpu', kind: 'cpu', name: 'CPU', pci: null, uuid: null })

describe('graphics cards', () => {
  it('lists a card once, whatever number of interfaces offers it', () => {
    const cards = cardsOf([device({}), device({ kind: 'cuda', name: 'CUDA0' }), cpu])
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ id: 'a', interfaces: [{ backend: 'cuda', device: 'CUDA0' }, { backend: 'vulkan', device: 'Vulkan0' }] })
  })
  it('keeps two cards of the same model apart, although the interfaces number them differently', () => {
    const cards = cardsOf([device({}), device({ name: 'Vulkan1', uuid: 'b', pci: '0000:02:00.0' }), device({ kind: 'cuda', name: 'CUDA0', uuid: 'b', pci: '0000:02:00.0' }), device({ kind: 'cuda', name: 'CUDA1' })])
    expect(cards.map((c) => [c.id, c.interfaces.map((i) => i.device).join()])).toEqual(expect.arrayContaining([['a', 'CUDA1,Vulkan0'], ['b', 'CUDA0,Vulkan1']]))
  })
  it('puts dedicated cards first and never combines cards without identification', () => {
    const cards = cardsOf([device({ type: 'igpu', name: 'Vulkan0', uuid: 'i', memoryTotal: 16 * GB }), device({ name: 'Vulkan1', uuid: null, pci: null }), device({ name: 'Vulkan2', uuid: null, pci: null })])
    expect(cards.map((c) => c.integrated)).toEqual([false, false, true])
  })
  it('selects another interface of the same card if the preferred one is missing', () => {
    const [both] = cardsOf([device({}), device({ kind: 'cuda', name: 'CUDA0' })])
    const [amd] = cardsOf([device({})])
    expect(deviceOn(both, 'cuda')).toEqual({ card: 'a', backend: 'cuda' })
    expect(deviceOn(both, 'vulkan')).toEqual({ card: 'a', backend: 'vulkan' })
    expect(deviceOn(amd, 'cuda')).toEqual({ card: 'a', backend: 'vulkan' })
    expect(deviceOn(null, 'cuda')).toBeNull()
    expect(translatorDevice(amd, 'cuda', 'x.dll')).toMatchObject({ name: 'Vulkan0', backend: 'vulkan', pci: '0000:01:00.0' })
  })
})
