const {
  CATEGORY_LABEL_MAP: BASE_CATEGORY_LABEL_MAP,
  getClientVehicleStatusText,
  getClientVehicleStatusClass,
  normalizeClientVehicleStatus
} = require("../../shared/domains/vehicleLabels")
const mockCategories = require("../../data/categories")

function garageQueryKey(filters) {
  return JSON.stringify([
    filters.category || "all", filters.city || "", filters.keyword || "",
    filters.availableOnly === true, filters.sortBy || "default",
    filters.quickFilter || "all"
  ])
}

const CATEGORY_LABEL_MAP = Object.assign({}, BASE_CATEGORY_LABEL_MAP)

mockCategories.forEach((item) => {
  CATEGORY_LABEL_MAP[item.id] = item.name
})

const normalizeGarageStatus = normalizeClientVehicleStatus

function attachStatusClass(car) {
  const normalizedStatus = normalizeClientVehicleStatus(car.status)
  return {
    ...car,
    garageStatus: normalizedStatus,
    statusText: getClientVehicleStatusText(car.status),
    statusClass: getClientVehicleStatusClass(car.status)
  }
}

function sortCars(carList) {
  return carList
    .slice()
    .sort((prev, next) => {
      const prevSort = Number(prev.sort || 0)
      const nextSort = Number(next.sort || 0)
      if (prevSort > 1000000 || nextSort > 1000000) {
        return nextSort - prevSort
      }

      return prevSort - nextSort
    })
    .map(attachStatusClass)
}

function buildCategoriesWithCount(carList, serverCountMap) {
  const countMap = serverCountMap && typeof serverCountMap === "object" ? { ...serverCountMap } : {}

  if (!serverCountMap) carList.forEach((car) => {
    const categoryId = String(car.category || "").trim()
    if (!categoryId) {
      return
    }

    countMap[categoryId] = (countMap[categoryId] || 0) + 1
  })

  const baseCategories = mockCategories
    .map((item) => ({
      id: String(item && item.id ? item.id : "").trim(),
      name: String(item && item.name ? item.name : "").trim()
    }))
    .filter((item) => item.id)

  const baseCategoryIds = baseCategories.map((item) => item.id)

  const dynamicCategories = Object.keys(countMap)
    .filter((id) => id !== "all" && !baseCategoryIds.includes(id))
    .sort()
    .map((id) => ({
      id,
      name: CATEGORY_LABEL_MAP[id] || id,
      count: countMap[id]
    }))

  const mergedBase = baseCategories.map((item) => ({
    id: item.id,
    name: item.name || CATEGORY_LABEL_MAP[item.id] || item.id,
    count: countMap[item.id] || 0
  }))

  return [
    {
      id: "all",
      name: "全部",
      count: Number.isFinite(Number(countMap.all)) ? Number(countMap.all) : carList.length
    }
  ]
    .concat(mergedBase)
    .concat(dynamicCategories)
}

function buildCategorySummary(categoryId, categories, filteredCars) {
  const currentCategory = categories.find((category) => category.id === categoryId) || {}
  const availableCars = filteredCars.filter((car) => normalizeGarageStatus(car.status) === "idle").length

  return {
    name: currentCategory.name || "",
    total: filteredCars.length,
    available: availableCars
  }
}

function matchesCarSearch(car, keyword) {
  const query = String(keyword || "").trim().toLowerCase()
  if (!query) {
    return true
  }
  const source = car && typeof car === "object" ? car : {}
  const tags = Array.isArray(source.tags) ? source.tags : []
  const searchText = [
    source.name,
    source.nickname,
    source.brand,
    source.category,
    CATEGORY_LABEL_MAP[source.category],
    source.location,
    ...tags
  ]
    .map((value) => String(value || "").toLowerCase())
    .join(" ")
  return searchText.includes(query)
}

function canLoadGarageRemotely() {
  return typeof wx !== "undefined" && wx.cloud && typeof wx.cloud.callFunction === "function"
}

function pickListCarFields(car) {
  if (!car || typeof car !== "object") {
    return car
  }
  const images = Array.isArray(car.images) ? car.images.slice(0, 4) : car.cover ? [car.cover] : []
  return {
    id: car.id,
    name: car.name,
    nickname: car.nickname,
    brand: car.brand,
    category: car.category,
    priceDay: Number(car.priceDay) || 0,
    priceText: car.priceDay > 0 ? `基础日租 ￥${Number(car.priceDay)} / 24小时` : car.priceText,
    status: car.status,
    statusText: car.statusText,
    location: car.location,
    tags: car.tags,
    cover: car.cover,
    coverPlaceholderText: car.coverPlaceholderText,
    sort: car.sort,
    images
  }
}

function getFilters(data, input = {}) {
  const { category = data.currentCategory, city = data.selectedCity,
    keyword = data.searchKeyword, availableOnly = data.availableOnly,
    sortBy = data.sortBy || "default" } = input
  return { category, city, keyword, availableOnly, sortBy }
}

function prepareCars(carList) {
  const ids = new Set()
  const unique = []
  for (const car of Array.isArray(carList) ? carList : []) {
    const id = String((car && car.id) || "").trim()
    if (!id || ids.has(id)) continue
    ids.add(id)
    unique.push(pickListCarFields(car))
  }
  return sortCars(unique)
}

function projectList(cars, categories, filters, summary = {}) {
  const { category, city, keyword, availableOnly, sortBy } = filters
  const group = cars.filter(car => category === "all" || car.category === category)
  const inCity = city ? group.filter(car => String(car.location || "").toLowerCase().includes(city.toLowerCase())) : group
  const filteredCars = inCity.filter(car => (!availableOnly || normalizeGarageStatus(car.status) === "idle") &&
    matchesCarSearch(car, keyword))
  if (sortBy === "price_asc" || sortBy === "price_desc") {
    const direction = sortBy === "price_asc" ? 1 : -1
    filteredCars.sort((a, b) => direction * (a.priceDay - b.priceDay))
  }
  const categorySummary = Number.isFinite(summary.categoryTotal)
    ? {
        name: (categories.find(item => item.id === category) || {}).name || "",
        total: summary.categoryTotal,
        available: Number.isFinite(summary.availableCount) ? summary.availableCount : 0
      }
    : buildCategorySummary(category, categories, inCity)
  return {
    currentCategory: category, selectedCity: city, searchKeyword: keyword, availableOnly, sortBy,
    filteredCars, categorySummary,
    searchResultCount: Number.isFinite(summary.total) ? summary.total : filteredCars.length
  }
}

function paginationFor(result, page, count, previous) {
  const pagination = {
    ...previous,
    page: Number.isInteger(result.page) ? result.page : page,
    hasMore: Boolean(result.hasMore)
  }
  for (const key of ["total", "searchedTotal", "categoryTotal", "availableCount"]) {
    if (Number.isFinite(Number(result[key]))) pagination[key] = Number(result[key])
  }
  if (!Number.isFinite(pagination.total)) pagination.total = count
  if ("truncated" in result) pagination.truncated = Boolean(result.truncated)
  if (result.categoryCounts && typeof result.categoryCounts === "object") pagination.categoryCounts = result.categoryCounts
  return pagination
}

module.exports = {
  getFilters, garageQueryKey, prepareCars, projectList, paginationFor,
  buildCategoriesWithCount, canLoadGarageRemotely
}
