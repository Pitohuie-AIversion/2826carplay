jest.mock("wx-server-sdk")

function createMockDb({ rolesData, vehiclesData, orderedError = null }) {
  const rolesGet = jest.fn().mockResolvedValue({ data: rolesData })

  const rolesLimit = jest.fn(() => ({ get: rolesGet }))
  const rolesWhere = jest.fn(() => ({ limit: rolesLimit }))
  const vehiclesLimit = jest.fn((limitValue) => ({
    get: jest.fn().mockResolvedValue({ data: vehiclesData.slice(0, limitValue) })
  }))
  const vehiclesSkip = jest.fn((offset) => ({
    limit: jest.fn((limitValue) => ({
      get: jest.fn().mockResolvedValue({ data: vehiclesData.slice(offset, offset + limitValue) })
    }))
  }))
  const vehiclesOrderedSkip = jest.fn((offset) => ({
    limit: jest.fn((limitValue) => ({
      get: orderedError
        ? jest.fn().mockRejectedValue(orderedError)
        : jest.fn().mockResolvedValue({ data: vehiclesData.slice(offset, offset + limitValue) })
    }))
  }))
  const vehiclesOrderBy = jest.fn(() => ({ skip: vehiclesOrderedSkip }))
  const vehiclesQuery = {
    limit: vehiclesLimit,
    skip: vehiclesSkip,
    orderBy: vehiclesOrderBy
  }
  const vehiclesField = jest.fn(() => vehiclesQuery)

  const db = {
    collection: jest.fn((name) => {
      if (name === "roles") {
        return { where: rolesWhere }
      }

      if (name === "vehicles") {
        return {
          ...vehiclesQuery,
          field: vehiclesField
        }
      }

      throw new Error(`Unexpected collection: ${name}`)
    })
  }

  return {
    db,
    rolesWhere,
    rolesLimit,
    rolesGet,
    vehiclesField,
    vehiclesLimit,
    vehiclesSkip,
    vehiclesOrderBy,
    vehiclesOrderedSkip
  }
}

async function loadVehicleListWith({ openid, mockDb }) {
  jest.resetModules()
  const freshCloud = require("wx-server-sdk")
  freshCloud.__reset()
  freshCloud.__setMockContext({ OPENID: openid })
  freshCloud.__setMockDb(mockDb)

  let mod = null
  jest.isolateModules(() => {
    mod = require("../cloudfunctions/vehicleList/index")
  })

  return mod
}

describe("cloudfunctions/vehicleList integration", () => {
  describe("网页只读入口", () => {
    const previousUid = process.env.WEB_VEHICLE_READER_UID
    afterEach(() => {
      if (previousUid === undefined) delete process.env.WEB_VEHICLE_READER_UID
      else process.env.WEB_VEHICLE_READER_UID = previousUid
      jest.dontMock("@cloudbase/node-sdk")
    })

    async function readAs(uid, isAnonymous, configured = true, page = {}, schedule) {
      if (configured) process.env.WEB_VEHICLE_READER_UID = "reader-uid"
      else delete process.env.WEB_VEHICLE_READER_UID
      jest.doMock("@cloudbase/node-sdk", () => ({ init: () => ({ auth: () => ({ getUserInfo: () => ({ uid, isAnonymous }) }) }) }))
      const get = jest.fn().mockResolvedValue({ data: page.records || [{ _id: "v1", brandModel: "A", priceDay: 0, status: "idle", createdByOpenid: "private" }] })
      const field = jest.fn(() => ({ orderBy: () => ({ limit: () => ({ get }) }) }))
      const where = jest.fn(() => ({ field }))
      const collection = jest.fn(schedule ? schedule.collection : () => ({ field, where }))
      const mod = await loadVehicleListWith({ openid: "", mockDb: { collection, command: { gt: value => ({ gt: value }), in: values => ({ encoded: JSON.stringify(values) }) } } })
      const result = await mod.main(schedule ? schedule.input : { action: "webReadVehicles", uid: "reader-uid", role: "admin", after: page.after })
      return { result, collection, field, where }
    }

    const scheduleInput = { action: 'webReadVehicleSchedule', vehicleId: 'v1', startDate: '2096-02-28', endDate: '2096-03-03' }
    async function overview(list, uid = 'reader-uid') {
      const end = jest.fn().mockResolvedValue({ list })
      const group = jest.fn(() => ({ end }))
      const { result, collection } = await readAs(uid, false, true, {}, {
        input: { action: 'webReadFleetOverview', status: 'active', uid: 'reader-uid' },
        collection: () => ({ aggregate: () => ({ group }) })
      })
      return { result, collection, group, end }
    }
    test('全队统计来自单次分组，不受分页或调用方筛选影响', async () => {
      const { result, collection, group, end } = await overview([{ _id:'idle', count:100 }, { _id:'active', count:20 }, { _id:'unknown', count:6 }])
      expect(collection).toHaveBeenCalledWith('vehicles')
      expect(group).toHaveBeenCalledWith({ _id: { $cond: [{ $in: [{ $ifNull:['$status', null] }, ['active','idle','maintenance','retired']] }, '$status', 'unknown'] }, count: { $sum:1 } })
      expect(end).toHaveBeenCalledTimes(1)
      expect(result).toEqual({ ok:true, total:126, counts:{ idle:100, active:20, maintenance:0, retired:0, unknown:6 }, countedAt:expect.any(String) })
    })
    test('空集合是零，缺失或损坏的统计不是零', async () => {
      expect((await overview([])).result).toMatchObject({ok:true,total:0})
      for (const list of [undefined, [{ _id:'unknown', count:-1 }], [{ _id:'active', count:2 }, { _id:'active', count:1 }]]) {
        expect((await overview(list)).result.code).toBe('INTERNAL_ERROR')
      }
    })
    test('全队概览未授权时不执行聚合', async () => {
      const { result, collection } = await overview([], 'other')
      expect(result.code).toBe('FORBIDDEN'); expect(collection).not.toHaveBeenCalled()
    })
    function scheduleDb(occupied, missingVehicle = false) {
      const { dayDocumentId } = require('../cloudfunctions/vehicleAvailabilityCheck/index')._test
      const locks = new Set(occupied.map(date => dayDocumentId('v1', date)))
      return name => ({ where: ({ _id }) => ({ field: fields => ({ limit: () => ({ get: async () => {
        expect(fields).toEqual({ _id: true })
        if (name === 'vehicles') return { data: missingVehicle ? [] : [{ _id }] }
        expect(name).toBe('vehicle_calendar_days')
        return { data: JSON.parse(_id.encoded).filter(id => locks.has(id)).map(id => ({ _id: id })) }
      } }) }) }) })
    }
    test('排期使用与小程序一致的日锁，跨月合并且不暴露锁及预约详情', async () => {
      const { result } = await readAs('reader-uid', false, true, {}, { input: scheduleInput, collection: scheduleDb(['2096-02-29','2096-03-01','2096-03-03']) })
      expect(result).toEqual({ ok: true, vehicleId: 'v1', startDate: '2096-02-28', endDate: '2096-03-03', occupiedRanges: [{ startDate:'2096-02-29', endDate:'2096-03-01' }, { startDate:'2096-03-03', endDate:'2096-03-03' }] })
    })
    test('排期鉴权失败直接拒绝，不读库', async () => {
      const { result, collection } = await readAs('other', false, true, {}, { input: scheduleInput, collection: scheduleDb([]) })
      expect(result.code).toBe('FORBIDDEN'); expect(collection).not.toHaveBeenCalled()
    })
    test.each([['2097-02-29','2097-03-01'],['2097-01-01','2097-04-01'],['2097-01-02','2097-01-01'],['2000-01-01','2000-01-01']])('排期拒绝无效日期范围 %s %s', async (startDate,endDate) => {
      const { result, collection } = await readAs('reader-uid', false, true, {}, { input:{ ...scheduleInput,startDate,endDate }, collection:scheduleDb([]) })
      expect(result.code).toBe('VALIDATION_ERROR'); expect(collection).not.toHaveBeenCalled()
    })
    test('允许恰好 90 天，查无锁和读失败区分处理', async () => {
      const input = { ...scheduleInput,startDate:'2097-01-01',endDate:'2097-03-31' }
      const read = collection => readAs('reader-uid', false, true, {}, { input, collection })
      expect((await read(scheduleDb([]))).result).toMatchObject({ok:true,occupiedRanges:[]})
      expect((await read(scheduleDb([],true))).result.code).toBe('NOT_FOUND')
      expect((await read(name => { if(name==='vehicles') return scheduleDb([])(name); throw new Error('collection not found') })).result.code).toBe('INTERNAL_ERROR')
    })

    test("车辆分页从最后展示的 ID 继续，不跳过第 51 辆", async () => {
      const records = Array.from({ length: 51 }, (_, i) => ({ _id: `v${100 + i}` }))
      const first = await readAs("reader-uid", false, true, { records })
      expect(first.result.vehicles).toHaveLength(50)
      expect(first.result.nextCursor).toBe('v149')
      const last = await readAs("reader-uid", false, true, { records: records.slice(50), after: first.result.nextCursor })
      expect(last.where).toHaveBeenCalledWith({ _id: { gt: 'v149' } })
      expect(last.result).toMatchObject({ vehicles: [{ id: 'v150' }], hasMore: false })
    })

    test("拒绝非字符串分页参数，不查询车辆", async () => {
      const { result, collection } = await readAs("reader-uid", false, true, { after: {} })
      expect(result.code).toBe('VALIDATION_ERROR')
      expect(collection).not.toHaveBeenCalled()
    })

    test.each([["", false, true], ["other", false, true], ["reader-uid", true, true], ["reader-uid", false, false]])(
      "无服务端授权时不读取集合 (%s, %s, %s)", async (uid, anonymous, configured) => {
        const { result, collection } = await readAs(uid, anonymous, configured)
        expect(result.code).toBe("FORBIDDEN")
        expect(collection).not.toHaveBeenCalled()
      }
    )
    test("只读账号仅收到车辆展示字段", async () => {
      const { result, field, collection } = await readAs("reader-uid", false)
      expect(collection).toHaveBeenCalledWith("vehicles")
      expect(field).toHaveBeenCalledWith({ _id: true, brandModel: true, status: true, priceDay: true })
      expect(result).toEqual({ ok: true, hasMore: false, vehicles: [{ id: "v1", brandModel: "A", priceDay: 0, status: "idle" }] })
    })
  })
  test("管理列表返回车辆修改版本，旧记录默认零", async () => {
    const mocks = createMockDb({ rolesData: [{ role: "admin" }], vehiclesData: [{ _id: "v1", vehicleVersion: 7 }, { _id: "v2" }] })
    const mod = await loadVehicleListWith({ openid: "admin_openid", mockDb: mocks.db })
    const result = await mod.main({})
    expect(result.ok).toBe(true)
    expect(result.list.find((item) => item.id === "v1").vehicleVersion).toBe(7)
    expect(result.list.find((item) => item.id === "v2").vehicleVersion).toBe(0)
  })

  test("管理列表带回已保存的保养及年检到期日供维保看板使用", async () => {
    const mocks = createMockDb({ rolesData: [{ role: "admin" }], vehiclesData: [{ _id: "v1", status: "idle", archiveDate: "2027-01-01", archiveReview: "2027-06-01" }] })
    const mod = await loadVehicleListWith({ openid: "admin_openid", mockDb: mocks.db })
    const result = await mod.main({})
    expect(result.ok).toBe(true)
    expect(result.list[0]).toMatchObject({ archiveDate: "2027-01-01", archiveReview: "2027-06-01" })
  })

  test("admin 查询全部车辆列表成功", async () => {
    const now = Date.now()
    const mocks = createMockDb({
      rolesData: [{ role: "admin" }],
      vehiclesData: [
        {
          _id: "v1",
          plateNumber: "京a12345",
          vehicleType: "sedan",
          brandModel: "BMW 740Li",
          registerDate: "2024-01-01",
          status: "active",
          location: "杭州",
          transmission: "automatic",
          fuelType: "gasoline",
          seats: 5,
          priceDay: 1299,
          vin: "VIN-MUST-NOT-BE-LISTED",
          engineNumber: "ENGINE-MUST-NOT-BE-LISTED",
          publicDescription: "详情页字段",
          note: "内部备注不得进入列表",
          publicMaterialsUpdatedDate: new Date(now).toISOString().slice(0, 10),
          publicInspectionDate: new Date(now).toISOString().slice(0, 10),
          publicInspectionSummary: "检查摘要",
          publicExteriorSummary: "外观摘要",
          publicInsuranceSummary: "保险摘要",
          publicAssistanceSummary: "救援摘要",
          publicArchiveReviewStatus: "reviewed",
          internalMaintenanceRecord: "不得进入列表",
          imageList: ["cloud://img1", "cloud://img2"],
          coverImage: "cloud://img1",
          createdByOpenid: "admin_1",
          createdAt: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString(),
          updatedAt: "2026-07-08T10:00:00.000Z"
        },
        {
          _id: "v2",
          plateNumber: "沪B67890",
          vehicleType: "suv",
          brandModel: "Audi Q5",
          registerDate: "2023-05-10",
          status: "maintenance",
          location: "上海",
          transmission: "automatic",
          fuelType: "gasoline",
          seats: 5,
          priceDay: 899,
          createdByOpenid: "admin_2",
          createdAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(),
          updatedAt: "2026-07-08T08:00:00.000Z"
        }
      ]
    })

    const vehicleList = await loadVehicleListWith({
      openid: "admin_openid",
      mockDb: mocks.db
    })

    const res = await vehicleList.main({ status: "all", keyword: "" })

    expect(res.ok).toBe(true)
    expect(res.total).toBe(2)
    expect(res.stats).toEqual({
      total: 2,
      active: 1,
      idle: 0,
      maintenance: 1,
      retired: 0
    })
    expect(res.dashboard).toEqual({
      idle: 0,
      active: 1,
      maintenance: 1,
      recentAdded7d: 1
    })
    expect(res.archiveDashboard).toEqual({
      current: 1,
      pending: 0,
      stale: 0,
      missing: 1,
      attention: 1
    })
    expect(res.recentAddedList).toEqual([
      {
        id: "v1",
        plateNumber: "京A12345",
        brandModel: "BMW 740Li",
        status: "active",
        location: "杭州",
        createdAt: expect.any(String)
      }
    ])
    expect(res.list[0].id).toBe("v1")
    expect(res.list[0].plateNumber).toBe("京A12345")
    expect(res.list[0].location).toBe("杭州")
    expect(res.list[0].priceDay).toBe(1299)
    expect(res.list[0].imageCount).toBe(2)
    expect(res.list[0].coverImage).toBe("cloud://img1")
    expect(res.list[0]).not.toHaveProperty("imageList")
    expect(res.list[0]).not.toHaveProperty("vin")
    expect(res.list[0]).not.toHaveProperty("engineNumber")
    expect(res.list[0]).not.toHaveProperty("publicDescription")
    expect(res.list[0]).not.toHaveProperty("note")
    expect(res.list[0]).not.toHaveProperty("internalMaintenanceRecord")
    expect(res.list[0].archiveHealth.status).toBe("current")
    expect(mocks.vehiclesField).toHaveBeenCalledWith({
      _id: true,
      plateNumber: true,
      vehicleType: true,
      brandModel: true,
      registerDate: true,
      status: true,
      vehicleVersion: true,
      location: true,
      transmission: true,
      fuelType: true,
      seats: true,
      priceDay: true,
      archiveDate: true,
      archiveReview: true,
      imageList: true,
      coverImage: true,
      publicMaterialsUpdatedDate: true,
      publicInspectionDate: true,
      publicInspectionSummary: true,
      publicExteriorSummary: true,
      publicInsuranceSummary: true,
      publicAssistanceSummary: true,
      publicArchiveReviewStatus: true,
      createdByOpenid: true,
      createdAt: true,
      updatedAt: true
    })
    expect(mocks.rolesWhere).toHaveBeenCalledWith({ openid: "admin_openid" })
    expect(mocks.rolesLimit).toHaveBeenCalledWith(20)
    expect(mocks.vehiclesOrderBy).toHaveBeenCalledWith("updatedAt", "desc")
    expect(mocks.vehiclesOrderedSkip).toHaveBeenCalledWith(0)
  })

  test("admin 按状态筛选车辆", async () => {
    const now = Date.now()
    const mocks = createMockDb({
      rolesData: [{ role: "admin" }],
      vehiclesData: [
        {
          _id: "v1",
          plateNumber: "京A12345",
          vehicleType: "sedan",
          brandModel: "BMW 740Li",
          registerDate: "2024-01-01",
          status: "active",
          location: "杭州",
          createdAt: new Date(now - 1 * 24 * 60 * 60 * 1000).toISOString()
        },
        {
          _id: "v2",
          plateNumber: "沪B67890",
          vehicleType: "suv",
          brandModel: "Audi Q5",
          registerDate: "2023-05-10",
          status: "maintenance",
          location: "上海",
          createdAt: new Date(now - 20 * 24 * 60 * 60 * 1000).toISOString()
        }
      ]
    })

    const vehicleList = await loadVehicleListWith({
      openid: "admin_openid",
      mockDb: mocks.db
    })

    const res = await vehicleList.main({ status: "maintenance" })

    expect(res.ok).toBe(true)
    expect(res.total).toBe(1)
    expect(res.list[0].brandModel).toBe("Audi Q5")
    expect(res.stats.maintenance).toBe(1)
    expect(res.dashboard).toEqual({
      idle: 0,
      active: 1,
      maintenance: 1,
      recentAdded7d: 1
    })
    expect(res.recentAddedList).toHaveLength(1)
    expect(res.recentAddedList[0].id).toBe("v1")
  })

  test("后台档案采用较新的检查日期，并将无效的旧日期计作缺失", async () => {
    const mocks = createMockDb({
      rolesData: [{ role: "admin" }],
      vehiclesData: [{
        _id: "v-inspection", status: "idle", publicMaterialsUpdatedDate: "2025-02-29",
        publicInspectionDate: "2025-03-14", publicArchiveReviewStatus: "reviewed",
        publicInspectionSummary: "检查摘要", publicExteriorSummary: "外观摘要",
        publicInsuranceSummary: "保险摘要", publicAssistanceSummary: "救援摘要"
      }]
    })
    const vehicleList = await loadVehicleListWith({ openid: "admin_openid", mockDb: mocks.db })
    const res = await vehicleList.main({ status: "all" })
    expect(res.list[0].archiveHealth).toMatchObject({ status: "missing", missingCount: 1, lastUpdatedDate: "2025-03-14" })
  })

  test("后台列表将长期未更新的完整档案标记为过期", async () => {
    const mocks = createMockDb({
      rolesData: [{ role: "admin" }],
      vehiclesData: [{
        _id: "v-stale",
        plateNumber: "京A12345",
        vehicleType: "sedan",
        brandModel: "BMW 740Li",
        registerDate: "2024-01-01",
        status: "idle",
        publicMaterialsUpdatedDate: "2025-01-01",
        publicInspectionDate: "2025-01-01",
        publicInspectionSummary: "检查摘要",
        publicExteriorSummary: "外观摘要",
        publicInsuranceSummary: "保险摘要",
        publicAssistanceSummary: "救援摘要",
        publicArchiveReviewStatus: "reviewed",
        createdAt: "2025-01-01T00:00:00.000Z",
        updatedAt: "2025-01-01T00:00:00.000Z"
      }]
    })
    const vehicleList = await loadVehicleListWith({ openid: "admin_openid", mockDb: mocks.db })
    const res = await vehicleList.main({ status: "all" })

    expect(res.ok).toBe(true)
    expect(res.list[0].archiveHealth.status).toBe("stale")
    expect(res.list[0].archiveHealth.statusText).toBe("资料已过期")
    expect(res.archiveDashboard).toMatchObject({ stale: 1, attention: 1 })
  })

  test("admin 按关键词筛选车辆", async () => {
    const mocks = createMockDb({
      rolesData: [{ role: "admin" }],
      vehiclesData: [
        {
          _id: "v1",
          plateNumber: "京A12345",
          vehicleType: "sedan",
          brandModel: "BMW 740Li",
          registerDate: "2024-01-01",
          status: "active",
          location: "杭州"
        },
        {
          _id: "v2",
          plateNumber: "沪B67890",
          vehicleType: "suv",
          brandModel: "Audi Q5",
          registerDate: "2023-05-10",
          status: "maintenance",
          location: "上海"
        }
      ]
    })

    const vehicleList = await loadVehicleListWith({
      openid: "admin_openid",
      mockDb: mocks.db
    })

    const res = await vehicleList.main({ keyword: "audi" })

    expect(res.ok).toBe(true)
    expect(res.total).toBe(1)
    expect(res.list[0].id).toBe("v2")
  })

  test("vehicle_manager 可查询车辆列表", async () => {
    const mocks = createMockDb({
      rolesData: [{ role: "vehicle_manager" }],
      vehiclesData: [
        {
          _id: "v1",
          plateNumber: "京A12345",
          vehicleType: "sedan",
          brandModel: "BMW 740Li",
          registerDate: "2024-01-01",
          status: "active",
          location: "杭州"
        }
      ]
    })

    const vehicleList = await loadVehicleListWith({
      openid: "vehicle_manager_openid",
      mockDb: mocks.db
    })

    const res = await vehicleList.main({ status: "all" })

    expect(res.ok).toBe(true)
    expect(res.total).toBe(1)
    expect(res.list[0].id).toBe("v1")
  })

  test("admin 可按扩展展示字段关键词筛选车辆", async () => {
    const mocks = createMockDb({
      rolesData: [{ role: "admin" }],
      vehiclesData: [
        {
          _id: "v1",
          plateNumber: "京A12345",
          vehicleType: "sedan",
          brandModel: "BMW 740Li",
          registerDate: "2024-01-01",
          status: "active",
          location: "杭州",
          fuelType: "gasoline"
        },
        {
          _id: "v2",
          plateNumber: "沪B67890",
          vehicleType: "suv",
          brandModel: "Audi Q5",
          registerDate: "2023-05-10",
          status: "maintenance",
          location: "上海",
          fuelType: "electric"
        }
      ]
    })

    const vehicleList = await loadVehicleListWith({
      openid: "admin_openid",
      mockDb: mocks.db
    })

    const res = await vehicleList.main({ keyword: "上海" })

    expect(res.ok).toBe(true)
    expect(res.total).toBe(1)
    expect(res.list[0].id).toBe("v2")
  })

  test("非法状态筛选返回 VALIDATION_ERROR", async () => {
    const mocks = createMockDb({
      rolesData: [{ role: "admin" }],
      vehiclesData: []
    })

    const vehicleList = await loadVehicleListWith({
      openid: "admin_openid",
      mockDb: mocks.db
    })

    const res = await vehicleList.main({ status: "invalid_status" })

    expect(res.ok).toBe(false)
    expect(res.code).toBe("VALIDATION_ERROR")
    expect(mocks.vehiclesOrderBy).not.toHaveBeenCalled()
  })

  test("非管理员查询返回 FORBIDDEN", async () => {
    const mocks = createMockDb({
      rolesData: [{ role: "user" }],
      vehiclesData: []
    })

    const vehicleList = await loadVehicleListWith({
      openid: "user_openid",
      mockDb: mocks.db
    })

    const res = await vehicleList.main({ status: "all" })

    expect(res).toEqual({
      ok: false,
      code: "FORBIDDEN",
      message: "权限不足"
    })
    expect(mocks.vehiclesOrderBy).not.toHaveBeenCalled()
  })

  test("超过 100 辆后仍可读取后续分页", async () => {
    const vehiclesData = Array.from({ length: 150 }, (_, index) => ({
      _id: `v${index}`,
      plateNumber: `浙A${String(index).padStart(5, "0")}`,
      vehicleType: "sedan",
      brandModel: `Vehicle ${index}`,
      status: "idle",
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString()
    }))
    const mocks = createMockDb({
      rolesData: [{ role: "admin" }],
      vehiclesData
    })
    const vehicleList = await loadVehicleListWith({
      openid: "admin_openid",
      mockDb: mocks.db
    })

    const res = await vehicleList.main({ status: "all", page: 7, pageSize: 20 })

    expect(res.ok).toBe(true)
    expect(res.total).toBe(150)
    expect(res.list).toHaveLength(10)
    expect(res.hasMore).toBe(false)
    expect(res.truncated).toBe(false)
    expect(mocks.vehiclesOrderedSkip).toHaveBeenCalledWith(100)
  })

  test("缺少 updatedAt 索引时自动降级读取", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {})
    const mocks = createMockDb({
      rolesData: [{ role: "admin" }],
      vehiclesData: [
        {
          _id: "v1",
          plateNumber: "浙A12345",
          vehicleType: "sedan",
          brandModel: "MX-5",
          status: "idle"
        }
      ],
      orderedError: new Error("missing updatedAt index")
    })
    const vehicleList = await loadVehicleListWith({
      openid: "admin_openid",
      mockDb: mocks.db
    })

    const res = await vehicleList.main({ status: "all" })

    expect(res.ok).toBe(true)
    expect(res.total).toBe(1)
    expect(mocks.vehiclesOrderedSkip).toHaveBeenCalledWith(0)
    expect(mocks.vehiclesSkip).toHaveBeenCalledWith(0)
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()
  })
})
