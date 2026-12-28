const cloudClient = require("./cloudClient")
const vehicleFormProgress = require("./vehicleFormProgress")

module.exports = {
  cloudClient,
  callCloud: cloudClient.callCloud,
  vehicleMaintenance: require("./vehicleMaintenance"),
  operationAlerts: require("./operationAlerts"),
  vehicleFormProgress,
  ...vehicleFormProgress
}
