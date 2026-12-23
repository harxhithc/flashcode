import { onMount } from "solid-js";
import { detectSketchBaudRate, type SerialPortInfo } from "../services/hardware";
import { useSerialEvents } from "./serial/useSerialEvents";
import { useSerialConnection } from "./serial/useSerialConnection";

export interface UseSerialMonitorOptions {
  getLiveCode: () => string;
  selectedPort: () => SerialPortInfo | null;
  isConsoleOpen: () => boolean;
  isUploading: () => boolean;
}

export function useSerialMonitor(options: UseSerialMonitorOptions) {
  const connection = useSerialConnection({
    selectedPort: options.selectedPort,
    isConsoleOpen: options.isConsoleOpen,
    isUploading: options.isUploading,
    addLog: (msg) => events.addLog(msg),
    resetPlotterAccumulator: () => events.resetPlotterAccumulator(),
  });

  const events = useSerialEvents({
    selectedPort: options.selectedPort,
    isConsoleOpen: options.isConsoleOpen,
    isUploading: options.isUploading,
    showTimestamp: connection.showTimestamp,
    onPaused: connection.handlePaused,
    onResumed: connection.handleResumed,
    onDisconnected: connection.handleDisconnected,
    onPortTakenOver: connection.handlePortTakenOver,
  });

  onMount(() => {
    connection.loadPersistedSettings();
    events.registerSerialListeners();
  });

  const detectedSketchBaud = () => {
    const code = options.getLiveCode ? options.getLiveCode() : "";
    return detectSketchBaudRate(code);
  };

  return {
    logBuffer: events.logBuffer,
    logVersion: events.logVersion,
    getLogsSnapshot: events.getLogsSnapshot,
    getLogsText: events.getLogsText,
    rawSerialBytes: events.rawSerialBytes,
    plotterFrames: events.plotterFrames,
    baudRate: connection.baudRate,
    setBaudRate: connection.setBaudRate,
    lineEnding: connection.lineEnding,
    setLineEnding: connection.setLineEnding,
    autoScroll: connection.autoScroll,
    toggleAutoScroll: connection.toggleAutoScroll,
    showTimestamp: connection.showTimestamp,
    toggleTimestamp: connection.toggleTimestamp,
    isPortTakenOver: connection.isPortTakenOver,
    setIsPortTakenOver: connection.setIsPortTakenOver,
    setIsMonitorPaused: connection.setIsMonitorPaused,
    addLog: events.addLog,
    addLogs: events.addLogs,
    enqueueLogs: events.enqueueLogs,
    handleClearLogs: events.handleClearLogs,
    handleClearPlotter: events.handleClearPlotter,
    handleSendSerial: connection.handleSendSerial,
    handleResetBoard: connection.handleResetBoard,
    detectedSketchBaud,
    clearActiveMonitorConnection: connection.clearActiveMonitorConnection,
  };
}
