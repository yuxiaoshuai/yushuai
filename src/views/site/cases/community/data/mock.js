export const roomTexts = [
  { name: '摄像头', class: 'camera-bg', type: '摄像头' },
  { name: '水管', class: 'water-bg', type: '水' },
  { name: '电表', class: 'electricity-bg', type: '电' },
]

// Demo data is stable between visits and deliberately includes normal/warning values.
export const parkData = {}
const buildings = ['A栋', 'B栋', 'C栋', 'D栋']
const electricity = [326, 478, 295, 462, 419, 352, 486, 278]
const water = [8, 16, 12, 6, 19, 7, 14, 9]
buildings.forEach((building, buildingIndex) => {
  parkData[building] = {}
  for (let floor = 1; floor <= 10; floor += 1) {
    const layer = `${floor}F`
    parkData[building][layer] = {}
    for (let room = 101; room <= 104; room += 1) {
      const index = (buildingIndex + floor - 1 + room - 101) % electricity.length
      parkData[building][layer][String(room)] = { 水: water[index], 电: electricity[index] }
    }
  }
})

export const cameraUrls = {
  摄像头A: '/demos/community/movie/1.mp4',
  摄像头B: '/demos/community/movie/2.mp4',
  摄像头C: '/demos/community/movie/3.mp4',
  摄像头1: '/demos/community/movie/1.mp4',
  摄像头2: '/demos/community/movie/2.mp4',
  摄像头3: '/demos/community/movie/3.mp4',
}

export function getCameraUrl(name = '') {
  const camera = name.match(/摄像头[ABC123]/)?.[0]
  return cameraUrls[camera] || cameraUrls.摄像头A
}

export function getRoomDetails(object, type) {
  let layer = object.parent
  while (layer && !/^\d+F(?:[._].*)?$/.test(layer.name)) layer = layer.parent
  const buildingName = layer?.parent?.name || 'A栋'
  const layerName = layer?.name?.match(/^\d+F/)?.[0] || '1F'
  const roomName = object.name.match(/^\d{3}/)?.[0] || ''
  return {
    楼栋: buildingName,
    楼层: layerName,
    房间号: roomName,
    度数: parkData[buildingName]?.[layerName]?.[roomName]?.[type] ?? 0,
    name: object.name,
    type,
    ...(type === '摄像头' ? { 摄像头: object.name, 视频: getCameraUrl(object.name) } : {}),
  }
}
