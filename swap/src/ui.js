import {isMobile, getUA} from 'react-device-detect';

const supportWalletsConfig = import.meta.env.VITE_SupportWallets;
const supportWallets = JSON.parse(supportWalletsConfig);
const payConfig =  import.meta.env.VITE_SUPPORT_COIN_CONFIG;
const supporCoins = JSON.parse(payConfig);


function truncateString(str) {
    if (str.length <= 12) {
        return str;
    }
    const start = str.slice(0, 4);
    const end = str.slice(-4);
    return `${start}....${end}`;
}

function getConnectWalletLiHtml(name, onlyId = false){
    const config = supportWallets[name];
    if(onlyId){
        return config.id;
    }
    let liHtml = '<li class="combobox-dropdown-item" role="menuitem" tabIndex="0" id="'+config.id+'"> <div class="currency-item currency-item__dark exchange-calculator--dropdown-currency-item"><div class="currency-item__left"><div><img class="currency-icon lazy currency-item--currency-icon" src="/assets/images/'+config.icon+'" alt="icon-'+config.id+'" decoding="async"/> </div></div><div class="currency-item__right"><span class="currency-item--ticker">'+config.name+'</span></div></div></li>';
    return {html:liHtml,id:config.id};
}

function getDeepLink(name) {
    let dappUrl = import.meta.env.VITE_DAPP_HTTPS_URL;
    let deepLink = "";
    if(name === 'imToken'){
        dappUrl =  import.meta.env.VITE_DAPP_HTTP_URL;
        dappUrl = encodeURIComponent(dappUrl);
        deepLink = "imtokenv2://navigate/DappView?url=" + dappUrl;
    }else if(name === 'OKX') {
        deepLink = "okx://wallet/dapp/url?dappUrl=" + encodeURIComponent(dappUrl);
        deepLink = "https://www.okx.com/download?deeplink=" + encodeURIComponent(deepLink);
    }else if (name === "MetaMask"){
        dappUrl = dappUrl.replace(/^https?:\/\//, '');
        deepLink = "https://metamask.app.link/dapp/"+ dappUrl;
    }
    return deepLink;
}

async function copyText(id) {
    try {
        const element = document.getElementById(id);
        if (!element) {
            throw new Error(`Element with id "${id}" not found.`);
        }

        const textToCopy = element.innerText;

        if (!navigator.clipboard) {
            throw new Error('Clipboard API is not supported in this browser.');
        }

        await navigator.clipboard.writeText(textToCopy);
        alert('文本已复制到剪贴板');
    } catch (err) {
        console.error('Failed to copy text: ', err);
        alert('复制文本失败: ' + err.message);
    }
}

function bindConnectWalletUIEvent(cls, id, callback, params){
    let clsDom = $('.' + cls);
    clsDom.off('click', 'li#'+id);
    clsDom.on('click', 'li#'+id,  function(){
         callback.call(this, params);
    });
}

export function initConnectWalletUI() {
    let  clickSet, id;
    let walletUiHtml = "<li class=\"combobox-dropdown-group\">可用钱包</li>";
    if (window.ethereum || window.okxwallet) {
        clickSet = {
            MetaMask : false,
            OKX: false,
            imToken:false
        };
        if (window.ethereum && window.ethereum.isMetaMask) {
            walletUiHtml += getConnectWalletLiHtml("MetaMask").html;
            clickSet.MetaMask = true;
        }
        if (window.okxwallet) {
            walletUiHtml += getConnectWalletLiHtml("OKX").html;
            clickSet.OKX = true;
        }
        const swalletDocument = $('.swallet');
        swalletDocument.html(walletUiHtml);
        if(clickSet.OKX){
            id = getConnectWalletLiHtml("OKX", true);
            bindConnectWalletUIEvent('swallet', id,  async function (isOkx) {
                await connectWallet(isOkx);
            }, true);
        }
        if(clickSet.MetaMask){
            id = getConnectWalletLiHtml("MetaMask", true);
            bindConnectWalletUIEvent('swallet', id,  async function(isOkx){
                await connectWallet(isOkx);
            },false);
        }
    } else if (isMobile) {
        if (/OKApp/i.test(getUA) || /imToken/i.test(getUA) || /MetaMask/i.test(getUA)) {
            return;
        }
        walletUiHtml += getConnectWalletLiHtml("MetaMask").html;
        walletUiHtml += getConnectWalletLiHtml("OKX").html;
        walletUiHtml += getConnectWalletLiHtml("imToken").html;
        walletUiHtml += getConnectWalletLiHtml("WalletConnect").html;
        const swalletDocument = $('.swallet');
        swalletDocument.html(walletUiHtml);
        id = getConnectWalletLiHtml("MetaMask", true);
        bindConnectWalletUIEvent('swallet', id,  function (wallet){
            window.location.href = getDeepLink(wallet);
        }, "MetaMask");
        id = getConnectWalletLiHtml("OKX", true);
        bindConnectWalletUIEvent('swallet', id,  function (wallet){
            window.location.href = getDeepLink(wallet);
        }, "OKX");
        id = getConnectWalletLiHtml("imToken", true);
        bindConnectWalletUIEvent('swallet', id,  function (wallet){
            window.location.href = getDeepLink(wallet);
        }, "imToken");
        id = getConnectWalletLiHtml("WalletConnect", true);
        bindConnectWalletUIEvent('swallet', id,  async function (){
            await connectWalletByWalletConnect();
        });
    }
}

export function showLoggedInUI() {
    $('#supportedWallet').modal('hide');
    $('#connect-wallet-button').hide();
    $('#address').text(truncateString(sessionStorage.getItem('userAddress')));
    $('#hide_address').text(sessionStorage.getItem('userAddress'));
    const loginInfoDom = $('#loginInfo');
    loginInfoDom.show();
    $('#disconnect_wallet').show();
    loginInfoDom.off('click').on('click', function (){
        copyText('hide_address');
    });
}

export function showLoggedOutUI(){
    $('#connect-wallet-button').show();
    $('#loginInfo').hide();
    $('#hide_address').text("");
    $('#disconnect_wallet').show(); // 确保disconnect_wallet按钮一直显示
}

export function payFromUiInit(){
    payFromChainUi();
    let selectCoin = $('#select_coin').val();
    let selectChain = $('#select_chain').val();
    $('#' + selectChain + '_sl').addClass("filter__button_active");
    $('#chain_select_show').text("选择网络：" + selectChain);
    payFromCoinUi(selectChain);
    $('#coin_li_' + selectCoin).addClass("combobox-dropdown-item_active");
}

function payFromChainUi() {
    const fromChains = supporCoins.payfromchain;
    let chainsHtml = "";
    if(fromChains.length>0){
        for (let i=0; i<fromChains.length; i++){
            let chain = fromChains[i];
            chainsHtml += '<button type="button" class="filter__button" id="'+chain+'_sl" onclick="changeChain(this);"><span style="padding-right: 10px;padding-left: 10px;"><img width="16" height="16" class="index_picture-image__9OjmX" src="/assets/images/'+chain+'.svg" alt="'+chain+' Chain" style="width: 16px; height: 16px;"/></span></button>';
        }
    }
    $('#support_chains').html(chainsHtml);
}

export function payFromCoinUi(chain){
    const coins = supporCoins.payfromcoin[chain];
    let coinsHtml = '<li class="combobox-dropdown-group">可用货币</li>';
    if(Object.keys(coins).length > 0){
        for (const key in coins) {
            coinsHtml += '<li class="combobox-dropdown-item" role="menuitem" tabindex="0" id="coin_li_'+key+'" onclick="selectCoin(this);">\n' +
                '                            <div class="currency-item currency-item__dark exchange-calculator--dropdown-currency-item">\n' +
                '                                <div class="currency-item__left">\n' +
                '                                    <div>\n' +
                '                                        <img class="currency-icon lazy currency-item--currency-icon"\n' +
                '                                             src="/assets/images/'+coins[key]['icon']+'" alt="icon-'+coins[key]['name']+'" decoding="async">\n' +
                '                                    </div>\n' +
                '                                </div>\n' +
                '                                <div class="currency-item__right">\n' +
                '                                    <span class="currency-item--ticker">'+key+'\n' +
                '                                        <sup class="currency-sup exchange-calculator--sup"\n' +
                '                                             style="background-color: rgb(255, 194, 65);">\n' +
                '                                        <span id="'+key+'_chain">'+chain+'</span>\n' +
                '                                        </sup>\n' +
                '                                    </span>\n' +
                '                                    <span class="currency-item--name">'+coins[key]['des']+'</span>\n' +
                '                                </div>\n' +
                '                            </div>\n' +
                '                        </li>';

        }
        $('#support_select_coins').html(coinsHtml);
    }else{
       let coinsHtml = '<li class="combobox-dropdown-item" role="menuitem" tabindex="0"><span class="currency-item--name">没有可用的货币可选</span></li>';
        $('#support_select_coins').html(coinsHtml);
    }
}

export function priceUiInit(){
    const  t = sessionStorage.getItem("ticker");
    const ticker = JSON.parse(t);
    if(ticker != null && ticker.hasOwnProperty('BTY-USDT') === true){
        const btyPriceDom = $('#bty_price');
        const selectCoinDom = $('#select_price');
        const selectCoin = $('#select_coin').val();
        if(ticker['BTY-USDT'] === "0"){
            btyPriceDom.text("");
        }else{
            btyPriceDom.text('$ '+ ticker['BTY-USDT']);
        }
        if(selectCoin !== "USDT"){
            selectCoinDom.text('$ '+ ticker[selectCoin + '-USDT']);
        }else{
            selectCoinDom.text("");
        }
    }
}

export function ExchangeRateUi(){
    const  t = sessionStorage.getItem("ticker");
    const ticker = JSON.parse(t);
    const selectCoin = $('#select_coin').val();
    const btyNumDom = $("#bty_num");
    const costNumDom = $("#cost_num");
    const costDom = $("#cost");
    const exchangeRateDom = $("#exchange_rate");
    let rate;
    if(ticker["BTY-USDT"] === 0){
        rate = "0";
        exchangeRateDom.text("-- " + selectCoin);
    }else{
        if(selectCoin === "USDT"){
            rate = ticker["BTY-USDT"].toFixed(3);
        }else{
            rate = (ticker["BTY-USDT"] / ticker[selectCoin + '-USDT']).toFixed(2);
        }
        exchangeRateDom.text(rate + " " + selectCoin);
    }
    let exchange_num = $('input[name="exchange_num"]:checked').val();
    if(exchange_num === "-1" || rate === "0"){
        btyNumDom.val("0.0");
        costNumDom.val("0.0");
        costDom.text("未获取到数量或汇率，暂时无法计算。");
    }else{
        let costNum = (rate * exchange_num).toFixed(2);
        btyNumDom.val(exchange_num);
        costNumDom.val(costNum);
        costDom.text(costNum + " " + selectCoin + " + Gas fees");
    }
}

export function TipBoxUi(id, title, content, ops = "Open", showCloseBtn = true){
    const tipDom = $('#' + id);
    const tipCloseDom = $('#' + id + ' .btn-close');
    const tipTitleDom = $('#' + id + ' .modal-title');
    const tipBodyDom = $('#' + id + ' .modal-body');
    if(ops === "Change"){
        tipTitleDom.text(title);
        tipBodyDom.html(content);
    }else if(ops === "Show_closeButton"){
        tipTitleDom.text(title);
        tipBodyDom.html(content);
        tipCloseDom.show();
    }else if(ops === "Open") {
        tipCloseDom.show();
        if (!showCloseBtn) {
            tipCloseDom.hide();
        }
        tipTitleDom.text(title);
        tipBodyDom.html(content);
        tipDom.modal('show');
    }else if(ops === "Close"){
        tipTitleDom.text("");
        tipBodyDom.html("");
        tipDom.modal('hide');
    }
}

