/**
 * CocoaPods check.
 *
 * CocoaPods trunk is the authoritative registry for Swift and Objective-C pods.
 *
 * Pod names are case sensitive: `Alamofire` exists and `alamofire` is a 404. So
 * the name is tried as typed, lowercased and capitalised before it reads as free.
 *
 * Verified against a known-taken and a known-free name.
 */
import { exactProbeAdapter } from '@/lib/sources/exact-probe'

export const cocoapodsAdapter = exactProbeAdapter({
  id: 'cocoapods',
  label: 'CocoaPods',
  probe: (n) => `https://trunk.cocoapods.org/api/v1/pods/${encodeURIComponent(n)}`,
  page: (n) => `https://cocoapods.org/pods/${encodeURIComponent(n)}`,
  kind: 'cocoa pod',
  caseSensitive: true,
})
