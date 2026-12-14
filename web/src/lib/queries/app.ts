// Device- and app-level queries: settings, runtimes, this person's profile and
// devices, sign-in links and code hosts.
import { useQuery } from "@tanstack/react-query";
import {
  forgesList,
  getAppInfo,
  getAppSettings,
  identityLinkSettings,
  listDeviceRequests,
  listMyDevices,
  listRuntimes,
  myProfile,
} from "@/lib/ipc";
import { qk } from "./keys";
import type { QueryOpts } from "./options";

type Data<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

export const useAppSettings = (opts?: QueryOpts<Data<typeof getAppSettings>>) =>
  useQuery({ queryKey: qk.settings(), queryFn: getAppSettings, ...opts });

export const useAppInfo = (opts?: QueryOpts<Data<typeof getAppInfo>>) =>
  useQuery({ queryKey: qk.appInfo(), queryFn: getAppInfo, ...opts });

export const useRuntimes = (opts?: QueryOpts<Data<typeof listRuntimes>>) =>
  useQuery({ queryKey: qk.runtimes(), queryFn: listRuntimes, ...opts });

export const useMyProfile = (opts?: QueryOpts<Data<typeof myProfile>>) =>
  useQuery({ queryKey: qk.myProfile(), queryFn: myProfile, ...opts });

export const useMyDevices = (opts?: QueryOpts<Data<typeof listMyDevices>>) =>
  useQuery({ queryKey: qk.myDevices(), queryFn: listMyDevices, ...opts });

export const useDeviceRequests = (opts?: QueryOpts<Data<typeof listDeviceRequests>>) =>
  useQuery({ queryKey: qk.deviceRequests(), queryFn: listDeviceRequests, ...opts });

export const useLinkSettings = (opts?: QueryOpts<Data<typeof identityLinkSettings>>) =>
  useQuery({ queryKey: qk.linkSettings(), queryFn: identityLinkSettings, ...opts });

/// Connected code hosts, without checking each one live.
export const useForges = (opts?: QueryOpts<Data<typeof forgesList>>) =>
  useQuery({ queryKey: qk.forges(), queryFn: () => forgesList(false), ...opts });
