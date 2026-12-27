include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-vpn-selector
PKG_VERSION:=1.0.5
PKG_RELEASE:=1
PKG_BUILD_DEPENDS:=luci-base/host
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-vpn-selector
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=VPN Selector
  PKGARCH:=all
  DEPENDS:=@USE_APK +luci-base +rpcd +ucode +ucode-mod-fs +ucode-mod-digest +ucode-mod-uci +curl +ca-bundle +jq +flock
endef

define Package/luci-app-vpn-selector/description
  Manage VPN subscriptions and switch healthy servers from LuCI.
  Exposes a loopback SOCKS endpoint without changing router networking at install.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

# Compile native LuCI catalogs on the SDK host, never on the router.
define Build/Compile
	$(foreach catalog,ui errors menu, \
		po2lmo ./po/$(catalog).ru.po "$(PKG_BUILD_DIR)/vpn-selector-$(catalog).ru.lmo" && \
		test -s "$(PKG_BUILD_DIR)/vpn-selector-$(catalog).ru.lmo" &&) :
endef

# Secrets are created at runtime, never part of the APK. These generated paths
# are kept across sysupgrade; apk add/upgrade/del do not own or replace them.
define Package/luci-app-vpn-selector/conffiles
/etc/vpn-selector/settings.json
/etc/vpn-selector/catalog.json
/etc/vpn-selector/xray.json
/etc/vpn-selector/update.json
/etc/vpn-selector/transaction
/etc/vpn-selector/previous/
/etc/config/.vpn-selector-pbr/
endef

# Deliberately keep the init scripts outside /etc/init.d in the APK payload.
# OpenWrt's default_postinst automatically enables/starts files listed there
# (even on clean install); the custom hook creates only inert symlinks.
define Package/luci-app-vpn-selector/install
	$(INSTALL_DIR) $(1)/usr/libexec/vpn-selector/init $(1)/usr/libexec/rpcd
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/vpn-selector
	$(INSTALL_BIN) ./files/usr/libexec/vpn-selector/worker $(1)/usr/libexec/vpn-selector/
	$(INSTALL_BIN) ./xray-bootstrap ./xray-platform $(1)/usr/libexec/vpn-selector/
	$(INSTALL_BIN) ./init.d/vpn-selector-manager $(1)/usr/libexec/vpn-selector/init/
	$(INSTALL_BIN) ./init.d/vpn-selector-xray $(1)/usr/libexec/vpn-selector/init/
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/luci.vpn-selector $(1)/usr/libexec/rpcd/
	$(foreach f,extract-core.uc manager.uc model.uc subscriptions.uc routing.uc, \
		$(INSTALL_DATA) ./files/usr/libexec/vpn-selector/$(f) $(1)/usr/libexec/vpn-selector/$(f);)
	$(INSTALL_DATA) ./files/usr/share/luci/menu.d/luci-app-vpn-selector.json $(1)/usr/share/luci/menu.d/
	$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/luci-app-vpn-selector.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_DATA) ./files/www/luci-static/resources/view/vpn-selector/overview.js $(1)/www/luci-static/resources/view/vpn-selector/
	$(INSTALL_DATA) ./files/www/luci-static/resources/view/vpn-selector/overview.css $(1)/www/luci-static/resources/view/vpn-selector/
	$(INSTALL_DATA) ./files/www/luci-static/resources/view/vpn-selector/error-text.js $(1)/www/luci-static/resources/view/vpn-selector/
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	$(foreach catalog,ui errors menu, \
		$(INSTALL_DATA) $(PKG_BUILD_DIR)/vpn-selector-$(catalog).ru.lmo $(1)/usr/lib/lua/luci/i18n/;)
endef

define Package/luci-app-vpn-selector/preinst
#!/bin/sh
root="$${IPKG_INSTROOT}"
for name in vpn-selector-manager vpn-selector-xray; do
	link="$$root/etc/init.d/$$name"
	target="/usr/libexec/vpn-selector/init/$$name"
	if [ -e "$$link" ] || [ -L "$$link" ]; then
		[ -L "$$link" ] && [ "$$(readlink "$$link")" = "$$target" ] || {
			echo "VPN Selector will not overwrite existing $$link" >&2
			exit 1
		}
	fi
done
# rc.common removes K?? links. Migrate the old non-padded stop link without
# enabling a service whose previous start link was removed by the admin.
name=vpn-selector-manager
link="$$root/etc/init.d/$$name"
target="/usr/libexec/vpn-selector/init/$$name"
old="$$root/etc/rc.d/K9$$name"
start="$$root/etc/rc.d/S99$$name"
stop="$$root/etc/rc.d/K09$$name"
relative="../init.d/$$name"
if [ "$${PKG_UPGRADE}" = 1 ] && [ -L "$$link" ] && [ "$$(readlink "$$link")" = "$$target" ] &&
	[ -L "$$old" ] && [ "$$(readlink "$$old")" = "$$relative" ] &&
	[ -L "$$start" ] && [ "$$(readlink "$$start")" = "$$relative" ]; then
	if [ ! -e "$$stop" ] && [ ! -L "$$stop" ]; then
		ln -s "$$relative" "$$stop" || exit 1
	elif [ ! -L "$$stop" ] || [ "$$(readlink "$$stop")" != "$$relative" ]; then
		echo "VPN Selector will not overwrite existing $$stop" >&2
		exit 1
	fi
fi
# Quiesce only our own running services before replacing executable code.
if [ -z "$$root" ] && [ "$${PKG_UPGRADE}" = 1 ]; then
	for name in vpn-selector-manager vpn-selector-xray; do
		link="/etc/init.d/$$name"
		if [ -x "$$link" ] && "$$link" running; then "$$link" stop || exit 1; fi
	done
fi
exit 0
endef

define Package/luci-app-vpn-selector/postinst
#!/bin/sh
root="$${IPKG_INSTROOT}"
for name in vpn-selector-manager vpn-selector-xray; do
	link="$$root/etc/init.d/$$name"
	target="/usr/libexec/vpn-selector/init/$$name"
	if [ ! -e "$$link" ] && [ ! -L "$$link" ]; then
		ln -s "$$target" "$$link" || exit 1
	fi
done
name=vpn-selector-manager
old="$$root/etc/rc.d/K9$$name"
link="$$root/etc/init.d/$$name"
if [ -L "$$link" ] && [ "$$(readlink "$$link")" = "/usr/libexec/vpn-selector/init/$$name" ] &&
	[ -L "$$old" ] && [ "$$(readlink "$$old")" = "../init.d/$$name" ]; then
	rm -f "$$old" || exit 1
fi
if [ -z "$$root" ]; then
	[ ! -x /etc/init.d/rpcd ] || /etc/init.d/rpcd reload >/dev/null 2>&1 || true
	# Start only services the administrator already opted into, on APK upgrade.
	# Legacy scripts named xray and vpn-selector are never touched here.
	if [ "$${PKG_UPGRADE}" = 1 ]; then
		for name in vpn-selector-xray vpn-selector-manager; do
			link="/etc/init.d/$$name"
			if "$$link" enabled; then "$$link" start || exit 1; fi
		done
	fi
fi
exit 0
endef

define Package/luci-app-vpn-selector/prerm
#!/bin/sh
root="$${IPKG_INSTROOT}"
for name in vpn-selector-manager vpn-selector-xray; do
	link="$$root/etc/init.d/$$name"
	target="/usr/libexec/vpn-selector/init/$$name"
	[ -L "$$link" ] && [ "$$(readlink "$$link")" = "$$target" ] || continue
	if [ -z "$$root" ] && "$$link" running; then "$$link" stop || exit 1; fi
	"$${SHELL:-/bin/sh}" "$$root/etc/rc.common" "$$link" disable || exit 1
	if [ "$$name" = vpn-selector-manager ]; then
		old="$$root/etc/rc.d/K9$$name"
		if [ -L "$$old" ] && [ "$$(readlink "$$old")" = "../init.d/$$name" ]; then
			rm -f "$$old" || exit 1
		fi
	fi
	rm -f "$$link" || exit 1
done
exit 0
endef

define Package/luci-app-vpn-selector/postrm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	rm -f /tmp/luci-indexcache.*
	[ ! -x /etc/init.d/rpcd ] || /etc/init.d/rpcd reload >/dev/null 2>&1 || true
fi
exit 0
endef

$(eval $(call BuildPackage,luci-app-vpn-selector))
