// Keys for a dry run of release.sh, in the form Sparkle's tools read from a file. The real key lies in the keychain and is
// made by Sparkle's generate_keys.
//   swift update-key.swift new             a private key
//   swift update-key.swift public <file>   the public part of the one in the file
import CryptoKit
import Foundation

let arguments = CommandLine.arguments
switch arguments.dropFirst().first {
case "new":
    print(Curve25519.Signing.PrivateKey().rawRepresentation.base64EncodedString())
case "public" where arguments.count == 3:
    let text = try String(contentsOfFile: arguments[2], encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
    let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Data(base64Encoded: text) ?? Data())
    print(key.publicKey.rawRepresentation.base64EncodedString())
default:
    FileHandle.standardError.write(Data("Usage: update-key.swift new | public <file>\n".utf8))
    exit(2)
}
